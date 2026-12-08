"""Find real risky weather on major US truck corridors over the next 4 days.

Run from the repo root:  python3 -I spikes/corridor_weather.py [load_lb]
One Open-Meteo batch request for all points (no key needed). Uses the app's own risk rules,
so the levels match what the analyze endpoint would show for a truck passing at that hour.
"""

import json
import pathlib
import sys
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone

ROOT = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend"))
from domain.risk import Level, classify  # noqa: E402

POINTS = {
    "I-80 WY": [("Cheyenne", 41.14, -104.82), ("Laramie", 41.31, -105.59), ("Arlington", 41.60, -106.21),
                ("Elk Mountain", 41.69, -106.41), ("Rawlins", 41.79, -107.24), ("Wamsutter", 41.67, -107.97),
                ("Rock Springs", 41.59, -109.20), ("Evanston", 41.27, -110.96)],
    "I-25 WY": [("Wheatland", 42.05, -104.95), ("Casper", 42.85, -106.30)],
    "I-90 MT": [("Billings", 45.78, -108.50), ("Big Timber", 45.83, -109.95), ("Livingston", 45.66, -110.56),
                ("Bozeman Pass", 45.66, -110.80), ("Butte", 46.00, -112.53), ("Missoula", 46.87, -114.00),
                ("Lookout Pass", 47.46, -115.70)],
    "I-15 MT": [("Great Falls", 47.50, -111.30)],
    "Cascades/Sierra": [("Snoqualmie Pass", 47.42, -121.41), ("Ellensburg", 46.99, -120.55),
                        ("Stevens Pass", 47.75, -121.09), ("White Pass", 46.64, -121.38),
                        ("Siskiyou Summit", 42.08, -122.60), ("Mt Shasta", 41.30, -122.31),
                        ("Donner Pass", 39.32, -120.33)],
    "I-84 OR": [("Pendleton", 45.67, -118.79), ("La Grande", 45.32, -118.09)],
    "Great Lakes": [("Buffalo", 42.89, -78.88), ("Erie", 42.13, -80.09), ("Ashtabula", 41.87, -80.79),
                    ("Watertown (I-81)", 43.97, -75.91), ("Mexico NY (I-81)", 43.46, -76.23),
                    ("South Bend (I-80/90)", 41.68, -86.25), ("Grand Rapids", 42.96, -85.67),
                    ("Gaylord (I-75)", 45.03, -84.67), ("Marquette", 46.54, -87.40), ("Duluth", 46.79, -92.10)],
    "Plains": [("Salina", 38.84, -97.61), ("Hays", 38.88, -99.33), ("Goodland", 39.35, -101.71),
               ("North Platte", 41.12, -100.77), ("Kearney", 40.70, -99.08), ("Lincoln", 40.81, -96.70),
               ("Oklahoma City", 35.47, -97.52), ("Amarillo", 35.20, -101.83), ("Tucumcari", 35.17, -103.72),
               ("Sioux Falls", 43.55, -96.73), ("Fargo", 46.88, -96.79), ("Bismarck", 46.81, -100.78),
               ("Dickinson", 46.88, -102.79), ("Des Moines", 41.59, -93.62), ("Wichita", 37.69, -97.34)],
    "Rockies/West": [("Vail Pass", 39.53, -106.22), ("Eisenhower Tunnel", 39.68, -105.92),
                     ("Park City", 40.65, -111.50), ("Flagstaff", 35.20, -111.65), ("Tejon Pass", 34.80, -118.88),
                     ("Cajon Pass", 34.30, -117.47)],
    "South/East": [("Houston", 29.76, -95.37), ("Lake Charles", 30.23, -93.22), ("Jackson MS", 32.30, -90.18),
                   ("Atlanta", 33.75, -84.39), ("Richmond", 37.54, -77.43), ("Hazleton PA (I-80/81)", 41.00, -75.90),
                   ("Harrisburg", 40.27, -76.88)],
}
VARS = "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"


def main():
    load = float(sys.argv[1]) if len(sys.argv) > 1 else 42_000
    flat = [(corridor, *p) for corridor, pts in POINTS.items() for p in pts]
    now = datetime.now(timezone.utc).replace(minute=0, second=0, microsecond=0)
    params = {
        "latitude": ",".join(f"{lat:.2f}" for _, _, lat, _ in flat),
        "longitude": ",".join(f"{lon:.2f}" for _, _, _, lon in flat),
        "hourly": VARS, "wind_speed_unit": "mph", "precipitation_unit": "inch",
        "timeformat": "unixtime", "timezone": "GMT",
        "start_hour": now.strftime("%Y-%m-%dT%H:%M"), "end_hour": (now + timedelta(hours=96)).strftime("%Y-%m-%dT%H:%M"),
    }
    url = "https://api.open-meteo.com/v1/forecast?" + urllib.parse.urlencode(params, safe=",:")
    with urllib.request.urlopen(url, timeout=60) as r:
        data = json.load(r)
    print(f"{len(flat)} points, hours {params['start_hour']}Z to {params['end_hour']}Z, cargo {load:,.0f} lb\n")

    hits = []
    for (corridor, name, lat, lon), item in zip(flat, data):
        h = item["hourly"]
        worst = (Level.LOW, None, None)
        for i, t in enumerate(h["time"]):
            # Rain and snow are totals for the hour before the stamp; pair them with the wind at its start.
            if i == 0:
                continue
            wind = h["wind_speed_10m"][i - 1]
            a = classify(wind, h["rain"][i] + h["showers"][i], h["snowfall"][i], load)
            if a.level is not None and a.level > worst[0]:
                worst = (a.level, t - 3600, a)
            if a.level is not None and a.level >= Level.MODERATE:
                hits.append((corridor, name, lat, lon, t - 3600, a, wind, h["rain"][i] + h["showers"][i], h["snowfall"][i]))
        level, t, a = worst
        when = datetime.fromtimestamp(t, timezone.utc).strftime("%a %d %H:00Z") if t else ""
        print(f"{corridor:16} {name:24} max wind {max(v for v in h['wind_speed_10m'] if v is not None):5.1f} mph  "
              f"gust {max(v for v in h['wind_gusts_10m'] if v is not None):5.1f}  "
              f"rain {max(a_ + b for a_, b in zip(h['rain'], h['showers'])):.2f}  snow {max(h['snowfall']):.2f}  "
              f"-> {level.name:9} {when} {a.cause if a else ''}")

    print(f"\nHours at Moderate or above: {len(hits)}")
    by_point = {}
    for hit in hits:
        by_point.setdefault(hit[1], []).append(hit)
    for name, rows in sorted(by_point.items(), key=lambda kv: -max(r[5].level for r in kv[1])):
        top = max(rows, key=lambda r: r[5].level)
        first, last = min(r[4] for r in rows), max(r[4] for r in rows)
        fmt = lambda t: datetime.fromtimestamp(t, timezone.utc).strftime("%a %d %H:00Z")
        print(f"  {name:24} ({top[2]:.2f},{top[3]:.2f}) {len(rows):3d} h from {fmt(first)} to {fmt(last)}; "
              f"worst {top[5].level.name} at {fmt(top[4])}: wind {top[6]:.1f}, rain {top[7]:.2f}, snow {top[8]:.2f} ({top[5].cause})")


if __name__ == "__main__":
    main()
