"""Where to sample weather for the corridor heatmap. Pure: no I/O, no clock.

Distances use an equirectangular approximation, which is accurate to well under a mile at
these scales and fast enough to run on every heatmap request.
"""

import math
from typing import NamedTuple

MILES_PER_DEG_LAT = 69.05
START_SPACING_MILES = 8.0
SPACING_STEP = 1.12


def miles_between(a, b):
    mid = math.radians((a[0] + b[0]) / 2)
    dy = (b[0] - a[0]) * MILES_PER_DEG_LAT
    dx = (b[1] - a[1]) * MILES_PER_DEG_LAT * math.cos(mid)
    return math.hypot(dx, dy)


class _Near:
    """Answers "is this point within `radius` miles of any of these points" using buckets."""

    def __init__(self, points, radius):
        self.radius = radius
        self.size = radius / MILES_PER_DEG_LAT  # bucket edge in degrees of latitude
        self.buckets = {}
        for p in points:
            self.buckets.setdefault(self._key(p), []).append(p)

    def _key(self, p):
        return math.floor(p[0] / self.size), math.floor(p[1] / self.size)

    def any_within(self, p):
        # A degree of longitude is shorter than one of latitude, so search wider in longitude.
        reach = math.ceil(1 / max(0.2, math.cos(math.radians(p[0]))))
        i, j = self._key(p)
        for di in (-1, 0, 1):
            for dj in range(-reach, reach + 1):
                for q in self.buckets.get((i + di, j + dj), ()):
                    if miles_between(p, q) <= self.radius:
                        return True
        return False


def _densify(line, step_miles):
    out = [line[0]]
    for a, b in zip(line, line[1:]):
        n = max(1, math.ceil(miles_between(a, b) / step_miles))
        out += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]
    return out


class Grid(NamedTuple):
    points: list  # [(lat, lon)], each at (south + row * dlat, west + col * dlon)
    spacing: float  # miles
    south: float
    west: float
    dlat: float
    dlon: float


def band_grid(lines, band_miles=40, max_points=200):
    """A regular grid covering everything within `band_miles` of any line [(lat, lon)], with the
    finest spacing (from 8 miles up) that stays within `max_points`. The points lie on a regular
    lat/lon lattice, so the browser can interpolate cell by cell."""
    dense = [p for line in lines for p in _densify(line, 2.0)]
    near = _Near(dense, band_miles)
    south = min(p[0] for p in dense) - band_miles / MILES_PER_DEG_LAT
    north = max(p[0] for p in dense) + band_miles / MILES_PER_DEG_LAT
    mid = math.radians((south + north) / 2)
    pad_lon = band_miles / (MILES_PER_DEG_LAT * math.cos(mid))
    west = min(p[1] for p in dense) - pad_lon
    east = max(p[1] for p in dense) + pad_lon

    spacing = START_SPACING_MILES
    while True:
        dlat = spacing / MILES_PER_DEG_LAT
        dlon = spacing / (MILES_PER_DEG_LAT * math.cos(mid))
        rows = int((north - south) / dlat) + 1
        cols = int((east - west) / dlon) + 1
        # Rough area estimate first, so long trips do not test every candidate at every spacing.
        if rows * cols * 0.25 <= max_points * 4:
            points = []
            for r in range(rows):
                for c in range(cols):
                    p = (south + r * dlat, west + c * dlon)
                    if near.any_within(p):
                        points.append(p)
                        if len(points) > max_points:
                            break
                if len(points) > max_points:
                    break
            if len(points) <= max_points:
                return Grid(points, spacing, south, west, dlat, dlon)
        spacing *= SPACING_STEP

