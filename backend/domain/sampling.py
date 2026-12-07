"""Checkpoint placement along a route line. Pure: no I/O, no clock."""

import math
from dataclasses import dataclass

M_PER_MILE = 1609.344
EARTH_RADIUS_M = 6_371_008.8
_EPS_MILES = 1e-6  # stops float noise from adding a sliver checkpoint before the destination


@dataclass(frozen=True)
class Checkpoint:
    lat: float
    lon: float
    miles: float  # along the route, scaled to the provider's distance
    represented_miles: float


def checkpoint_positions(total_miles, interval_miles):
    """0, d, 2d, ... plus the destination."""
    if total_miles <= 0 or interval_miles <= 0:
        raise ValueError("distance and interval must be positive")
    positions = []
    k = 0
    while k * interval_miles < total_miles - _EPS_MILES:
        positions.append(k * interval_miles)
        k += 1
    positions.append(total_miles)
    return positions


def represented_miles(positions):
    """Each checkpoint covers halfway back to its previous neighbour to halfway forward to the next."""
    out = []
    for i, p in enumerate(positions):
        back = (p - positions[i - 1]) / 2 if i > 0 else 0
        forward = (positions[i + 1] - p) / 2 if i < len(positions) - 1 else 0
        out.append(back + forward)
    return out


_TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
_DECODE = {c: i for i, c in enumerate(_TABLE)}


def decode_polyline(encoded):
    """HERE Flexible Polyline to [(lat, lon)]; a third dimension, if present, is dropped."""
    values = []
    value = shift = 0
    for ch in encoded:
        v = _DECODE[ch]
        value |= (v & 0x1F) << shift
        if v & 0x20:
            shift += 5
        else:
            values.append(value)
            value = shift = 0
    if not values or values[0] != 1:
        raise ValueError("unsupported Flexible Polyline version")
    header = values[1]
    factor = 10 ** (header & 15)
    step = 3 if (header >> 4) & 7 else 2
    signed = [~(u >> 1) if u & 1 else u >> 1 for u in values[2:]]
    lat = lon = 0
    points = []
    for i in range(0, len(signed), step):
        lat += signed[i]
        lon += signed[i + 1]
        points.append((lat / factor, lon / factor))
    return points


def haversine_m(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (*a, *b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * EARTH_RADIUS_M * math.asin(math.sqrt(h))


def cumulative_m(points):
    out = [0.0]
    for a, b in zip(points, points[1:]):
        out.append(out[-1] + haversine_m(a, b))
    return out


def point_at(points, cumulative, distance_m):
    """Point at a distance along the line, interpolated within its segment."""
    if distance_m <= 0:
        return points[0]
    if distance_m >= cumulative[-1]:
        return points[-1]
    lo, hi = 0, len(cumulative) - 1
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if cumulative[mid] <= distance_m:
            lo = mid
        else:
            hi = mid
    seg = cumulative[hi] - cumulative[lo]
    f = (distance_m - cumulative[lo]) / seg if seg else 0.0
    (a_lat, a_lon), (b_lat, b_lon) = points[lo], points[hi]
    return a_lat + (b_lat - a_lat) * f, a_lon + (b_lon - a_lon) * f


def place_checkpoints(points, provider_length_m, interval_miles):
    """Checkpoints measured along the line, then scaled so miles match the provider's distance."""
    if len(points) < 2:
        raise ValueError("route line needs at least two points")
    cumulative = cumulative_m(points)
    if cumulative[-1] <= 0:
        raise ValueError("route line has zero length")
    total_miles = provider_length_m / M_PER_MILE
    geometry_per_provider = cumulative[-1] / provider_length_m
    positions = checkpoint_positions(total_miles, interval_miles)
    result = []
    for miles, rep in zip(positions, represented_miles(positions)):
        lat, lon = point_at(points, cumulative, miles * M_PER_MILE * geometry_per_provider)
        result.append(Checkpoint(lat=lat, lon=lon, miles=miles, represented_miles=rep))
    return result


def simplify(points, tolerance_deg):
    """Douglas-Peucker in degrees. Only for drawing; never measure along the result."""
    return [points[i] for i in simplify_indices(points, tolerance_deg)]


def simplify_indices(points, tolerance_deg):
    """Indices of the points Douglas-Peucker keeps, so callers can look up distances on the full line."""
    if len(points) < 3:
        return list(range(len(points)))
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        first, last = stack.pop()
        (ay, ax), (by, bx) = points[first], points[last]
        dx, dy = bx - ax, by - ay
        norm = dx * dx + dy * dy
        worst, worst_d = None, tolerance_deg * tolerance_deg
        for i in range(first + 1, last):
            py, px = points[i]
            t = ((px - ax) * dx + (py - ay) * dy) / norm if norm else 0.0
            t = min(1.0, max(0.0, t))
            ex, ey = ax + t * dx - px, ay + t * dy - py
            d = ex * ex + ey * ey
            if d > worst_d:
                worst, worst_d = i, d
        if worst is not None:
            keep[worst] = True
            stack += [(first, worst), (worst, last)]
    return [i for i, k in enumerate(keep) if k]
