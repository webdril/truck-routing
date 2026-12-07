"""Regenerate the HERE test fixtures (keys never written). Run: python3 -I spikes/make_fixtures.py"""

import importlib.util
import json
import math
import pathlib

_spec = importlib.util.spec_from_file_location("spike", pathlib.Path(__file__).with_name("here_spike.py"))
spike = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(spike)

TRUCK = {"vehicle[grossWeight]": spike.gross_kg(45_000), "vehicle[speedCap]": 29.06,
         "spans": "duration,length,segmentRef"}
SECTION_KEYS = ("id", "type", "departure", "arrival", "summary", "polyline", "spans", "notices", "transport")


SPAN_KEYS = ("offset", "length", "duration")  # segmentRef only splits spans; tests don't need its text


def trim(resp):
    def section(s):
        out = {k: s[k] for k in SECTION_KEYS if k in s}
        out["spans"] = [{k: sp[k] for k in SPAN_KEYS} for sp in s["spans"]]
        return out
    return {"routes": [{"id": r["id"], "sections": [section(s) for s in r["sections"]]} for r in resp["routes"]]}


def save(name, resp):
    text = json.dumps(trim(resp), separators=(",", ":"))
    assert spike.KEY not in text, "key leaked into fixture"
    (spike.FIXTURES / name).write_text(text + "\n")
    print(f"    saved {name} ({len(text) // 1024} KB)")


def bbox(p, half_mi):
    dlat = half_mi / 69.0
    dlon = half_mi / (69.0 * math.cos(math.radians(p[0])))
    return f"bbox:{p[1] - dlon:.4f},{p[0] - dlat:.4f},{p[1] + dlon:.4f},{p[0] + dlat:.4f}"


def main():
    spike.KEY = spike.load_key()
    _, chi, _, indy = spike.TRIPS["short"]
    normal = spike.route(chi, indy, alternatives=6, **TRUCK)
    save("here_truck_chi_indy_alt6.json", normal)

    pts = spike.densify(spike.decode(normal["routes"][0]["sections"][0]["polyline"]))
    avoided = spike.route(chi, indy, alternatives=0, **TRUCK, **{"avoid[areas]": bbox(pts[len(pts) // 2], 12)})
    save("here_truck_chi_indy_avoid_mid.json", avoided)

    dal, hou = (32.7767, -96.7970), (29.7604, -95.3698)
    save("here_truck_dal_hou_alt6.json", spike.route(dal, hou, alternatives=6, **TRUCK))


if __name__ == "__main__":
    main()
