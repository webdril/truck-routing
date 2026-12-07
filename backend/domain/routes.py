"""Choosing three distinct truck routes from provider candidates. Pure: no I/O, no clock.

Overlap is measured on a grid of about 55 m cells with a one-cell ring, so parallel
carriageways of the same road count as shared.
"""

import math
from dataclasses import dataclass, field
from functools import cached_property

from .sampling import M_PER_MILE, cumulative_m, haversine_m, point_at

MAX_ROUTES = 3
MAX_TIME_RATIO = 1.6
MAX_SHARED = 0.85
MAX_REVISIT = 0.02
REVISIT_GAP_M = 2_000
STEP_M = 100
CELL_DEG = 0.0005
FALLBACK_HALF_MILES = (12, 12, 20, 20)
_RING = [(di, dj) for di in (-1, 0, 1) for dj in (-1, 0, 1)]


def _cell(p):
    return round(p[0] / CELL_DEG), round(p[1] / CELL_DEG)


@dataclass(frozen=True)
class Footprint:
    cells: list  # cell of each densified point
    weights: list  # metres of line each point stands for
    near: frozenset  # every cell within one ring of the line

    @classmethod
    def of(cls, points):
        cells, weights = [_cell(points[0])], [0.0]
        for a, b in zip(points, points[1:]):
            d = haversine_m(a, b)
            n = max(1, math.ceil(d / STEP_M))
            for i in range(1, n + 1):
                f = i / n
                cells.append(_cell((a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f)))
                weights.append(d / n)
        near = frozenset((i + di, j + dj) for i, j in set(cells) for di, dj in _RING)
        return cls(cells, weights, near)

    @property
    def length_m(self):
        return sum(self.weights)


def shared_fraction(a, b):
    """Share of line A's length that runs along line B."""
    total = a.length_m
    if not total:
        return 1.0
    return sum(w for c, w in zip(a.cells, a.weights) if c in b.near) / total


def revisit_fraction(fp):
    """Share of the length that comes back to a place the route left more than 2 km earlier."""
    first_seen = {}
    travelled = revisited = 0.0
    for (i, j), w in zip(fp.cells, fp.weights):
        travelled += w
        if any(first_seen.get((i + di, j + dj), travelled) < travelled - REVISIT_GAP_M for di, dj in _RING):
            revisited += w
        first_seen.setdefault((i, j), travelled)
    return revisited / travelled if travelled else 0.0


@dataclass(frozen=True)
class Candidate:
    key: str
    points: list = field(repr=False)  # [(lat, lon)]
    duration_s: float
    critical: bool = False  # the provider returned a critical notice

    @cached_property
    def footprint(self):
        return Footprint.of(self.points)


def _problem(c, kept, fastest_s):
    if c.critical:
        return "has a critical restriction notice"
    if c.duration_s > MAX_TIME_RATIO * fastest_s:
        return f"takes {c.duration_s / fastest_s:.2f} times the fastest time (limit 1.6)"
    if revisit_fraction(c.footprint) > MAX_REVISIT:
        return "goes out and back along the same road"
    for k in kept:
        shared = shared_fraction(c.footprint, k.footprint)
        if shared > MAX_SHARED:
            return f"shares {shared:.0%} of its length with route {k.key}"
    return None


def pick(candidates, kept=None):
    """Keep the fastest usable route, then add the most different usable ones, up to three.
    With `kept`, only add to it. Returns (kept, [(candidate, reason)] for rejected ones)."""
    rejected = []
    kept = list(kept or [])
    pool = list(candidates)
    if not kept:
        usable = []
        for c in pool:
            why = _problem(c, [], c.duration_s)
            (rejected.append((c, why)) if why else usable.append(c))
        if not usable:
            return [], rejected
        kept = [min(usable, key=lambda c: c.duration_s)]
        pool = [c for c in usable if c is not kept[0]]
    fastest = kept[0]
    pool.sort(key=lambda c: shared_fraction(c.footprint, fastest.footprint))
    for c in pool:
        if len(kept) >= MAX_ROUTES:
            break
        why = _problem(c, kept, fastest.duration_s)
        (rejected.append((c, why)) if why else kept.append(c))
    return kept, rejected


def midpoint(points):
    cumulative = cumulative_m(points)
    return point_at(points, cumulative, cumulative[-1] / 2)


def bbox_around(point, half_miles):
    """(west, south, east, north) of a box reaching `half_miles` each side of the point."""
    half_m = half_miles * M_PER_MILE
    dlat = math.degrees(half_m / 6_371_008.8)
    dlon = dlat / math.cos(math.radians(point[0]))
    return point[1] - dlon, point[0] - dlat, point[1] + dlon, point[0] + dlat


def _contains(box, p):
    w, s, e, n = box
    return w <= p[1] <= e and s <= p[0] <= n


def fallback_boxes(kept):
    """Avoid-area boxes for each fallback call, in order: the fastest route's midpoint at 12 mi,
    plus each kept alternative's, then both again at 20 mi. A box that would cover the origin or
    destination is left out, since HERE cannot route around it."""
    ends = (kept[0].points[0], kept[0].points[-1])
    steps = []
    for i, half in enumerate(FALLBACK_HALF_MILES):
        routes = kept[:1] if i % 2 == 0 else kept
        boxes = [bbox_around(midpoint(r.points), half) for r in routes]
        steps.append([b for b in boxes if not any(_contains(b, p) for p in ends)])
    return steps
