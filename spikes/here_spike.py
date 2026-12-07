"""Milestone 0 spike: live HERE Routing v8 truck checks.

Run from the repo root:  python3 -I spikes/here_spike.py
Reads HERE_API_KEY from .env. The key is never printed or written to disk;
saved fixtures are scrubbed and checked for it before writing.
"""

import itertools
import json
import math
import pathlib
import sys
import urllib.error
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "backend" / "tests" / "fixtures"
ROUTER = "https://router.hereapi.com/v8/routes"
LB_TO_KG = 0.45359237
TRACTOR_TRAILER_LB = 35_000
M_PER_MILE = 1609.344

TRIPS = {
    "short": ("Chicago, IL", (41.8781, -87.6298), "Indianapolis, IN", (39.7684, -86.1581)),
    "medium": ("Dallas, TX", (32.7767, -96.7970), "Denver, CO", (39.7392, -104.9903)),
    "long": ("Chicago, IL", (41.8781, -87.6298), "Los Angeles, CA", (34.0522, -118.2437)),
}


def load_key():
    for line in (ROOT / ".env").read_text().splitlines():
        if line.startswith("HERE_API_KEY="):
            key = line.split("=", 1)[1].strip().strip('"').strip("'")
            if key:
                return key
    sys.exit("HERE_API_KEY is empty in .env")


KEY = ""  # set in main()


def redact(text):
    return text.replace(KEY, "<redacted>")


def route(origin, dest, **extra):
    params = {
        "transportMode": "truck",
        "origin": f"{origin[0]},{origin[1]}",
        "destination": f"{dest[0]},{dest[1]}",
        "return": "polyline,summary",
        "spans": "duration,length,segmentRef",  # length/duration alone come back as one span per section
        "departureTime": "any",  # ignore live traffic so variants are comparable
        **extra,
    }
    qs = urllib.parse.urlencode({**params, "apiKey": KEY}, safe=",!:;=|")
    try:
        with urllib.request.urlopen(f"{ROUTER}?{qs}", timeout=60) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        sys.exit(f"HERE HTTP {e.code}: {redact(e.read().decode()[:500])}")


# Flexible Polyline decoder (https://github.com/heremaps/flexible-polyline)
_TABLE = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
_DEC = {c: i for i, c in enumerate(_TABLE)}


def _varints(s):
    value = shift = 0
    for ch in s:
        v = _DEC[ch]
        value |= (v & 0x1F) << shift
        if v & 0x20:
            shift += 5
        else:
            yield value
            value = shift = 0


def decode(s):
    it = _varints(s)
    if next(it) != 1:
        raise ValueError("unsupported polyline version")
    header = next(it)
    factor = 10 ** (header & 15)
    third_dim = (header >> 4) & 7
    lat = lng = 0
    out = []
    to_signed = lambda u: ~(u >> 1) if u & 1 else u >> 1
    for u in it:
        lat += to_signed(u)
        lng += to_signed(next(it))
        if third_dim:
            next(it)
        out.append((lat / factor, lng / factor))
    return out


def haversine_m(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (*a, *b))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 2 * 6_371_008.8 * math.asin(math.sqrt(h))


def densify(points, step_m=100):
    out = [points[0]]
    for a, b in zip(points, points[1:]):
        n = max(1, int(haversine_m(a, b) // step_m))
        out += [(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n) for i in range(1, n + 1)]
    return out


CELL = 0.0005  # about 55 m; a neighbour ring tolerates parallel carriageways


def cells(points):
    return {(round(p[0] / CELL), round(p[1] / CELL)) for p in points}


def shared_fraction(a_pts, b_cells):
    """Share of route A's length that runs along route B."""
    hit = 0
    for p in a_pts:
        i, j = round(p[0] / CELL), round(p[1] / CELL)
        if any((i + di, j + dj) in b_cells for di in (-1, 0, 1) for dj in (-1, 0, 1)):
            hit += 1
    return hit / len(a_pts)


def routes_summary(resp):
    rows = []
    for r in resp.get("routes", []):
        secs = r["sections"]
        length = sum(s["summary"]["length"] for s in secs)
        duration = sum(s["summary"]["duration"] for s in secs)
        pts = [p for s in secs for p in decode(s["polyline"])]
        span_len = sum(sp.get("length", 0) for s in secs for sp in s.get("spans", []))
        span_dur = sum(sp.get("duration", 0) for s in secs for sp in s.get("spans", []))
        notices = [n for s in secs for n in s.get("notices", [])]
        rows.append(dict(length=length, duration=duration, pts=pts, span_len=span_len,
                         span_dur=span_dur, n_spans=sum(len(s.get("spans", [])) for s in secs),
                         notices=notices))
    return rows


def describe(rows):
    for i, r in enumerate(rows, 1):
        mi, hrs = r["length"] / M_PER_MILE, r["duration"] / 3600
        print(f"    route {i}: {mi:7.1f} mi  {hrs:5.2f} h  {mi / hrs:4.1f} mph avg  spans={r['n_spans']}"
              f"  span sums len={r['span_len'] - r['length']:+d} m dur={r['span_dur'] - r['duration']:+d} s"
              f"  notices={[(n.get('code'), n.get('severity')) for n in r['notices']]}")


def overlap(rows):
    dense = [densify(r["pts"]) for r in rows]
    cs = [cells(d) for d in dense]
    for i, j in itertools.combinations(range(len(rows)), 2):
        print(f"    overlap {i + 1}-{j + 1}: {shared_fraction(dense[i], cs[j]):5.1%} of {i + 1} on {j + 1}, "
              f"{shared_fraction(dense[j], cs[i]):5.1%} of {j + 1} on {i + 1}")


def save_fixture(name, resp):
    text = json.dumps(resp, indent=1)
    assert KEY not in text, "key leaked into fixture"
    FIXTURES.mkdir(parents=True, exist_ok=True)
    (FIXTURES / name).write_text(text + "\n")
    print(f"    saved {name} ({len(text) // 1024} KB)")


def gross_kg(cargo_lb):
    return round((cargo_lb + TRACTOR_TRAILER_LB) * LB_TO_KG)


def main():
    global KEY
    KEY = load_key()
    for label, (on, o, dn, d) in TRIPS.items():
        print(f"\n== {label}: {on} -> {dn}")
        for alts in (2, 6):
            resp = route(o, d, alternatives=alts)
            rows = routes_summary(resp)
            print(f"  alternatives={alts}: {len(rows)} routes")
            describe(rows)
        overlap(rows)
        if label == "short":
            save_fixture("here_truck_short_alt6.json", resp)

    print("\n== gross weight and speed cap (medium trip, alternatives=6)")
    _, o, _, d = TRIPS["medium"]
    variants = {
        "no weight": {},
        "cargo 0 lb": {"vehicle[grossWeight]": gross_kg(0)},
        "cargo 45,000 lb": {"vehicle[grossWeight]": gross_kg(45_000)},
        "cargo 80,000 lb": {"vehicle[grossWeight]": gross_kg(80_000)},
        "cargo 45,000 + cap 65 mph": {"vehicle[grossWeight]": gross_kg(45_000), "vehicle[speedCap]": 29.06},
        "cargo 45,000 + cap 60 mph": {"vehicle[grossWeight]": gross_kg(45_000), "vehicle[speedCap]": 26.82},
    }
    for name, extra in variants.items():
        resp = route(o, d, alternatives=6, **extra)
        rows = routes_summary(resp)
        print(f"  {name}: {len(rows)} routes")
        describe(rows)
        if name == "cargo 80,000 lb":
            save_fixture("here_truck_medium_heavy.json", resp)


if __name__ == "__main__":
    main()
