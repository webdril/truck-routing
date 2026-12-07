import json
import pathlib

import pytest

from domain.routes import (
    Candidate,
    Footprint,
    bbox_around,
    fallback_boxes,
    midpoint,
    pick,
    revisit_fraction,
    shared_fraction,
)
from domain.sampling import decode_polyline, haversine_m

FIXTURES = pathlib.Path(__file__).parents[1] / "fixtures"


def line(lat0, lon0, lat1, lon1, n=200):
    return [(lat0 + (lat1 - lat0) * i / n, lon0 + (lon1 - lon0) * i / n) for i in range(n + 1)]


EAST = line(40.0, -90.0, 40.0, -89.0)  # about 85 km
EAST_5KM_NORTH = line(40.045, -90.0, 40.045, -89.0)


def cand(key, points, minutes, critical=False):
    return Candidate(key=key, points=points, duration_s=minutes * 60, critical=critical)


def test_identical_lines_share_everything():
    a = Footprint.of(EAST)
    assert shared_fraction(a, Footprint.of(list(EAST))) == pytest.approx(1.0)


def test_parallel_lines_5km_apart_share_nothing():
    assert shared_fraction(Footprint.of(EAST), Footprint.of(EAST_5KM_NORTH)) == 0.0


def test_parallel_carriageway_30m_away_counts_as_shared():
    other = line(40.00027, -90.0, 40.00027, -89.0)  # about 30 m north
    assert shared_fraction(Footprint.of(EAST), Footprint.of(other)) == pytest.approx(1.0)


def test_half_shared():
    half = line(40.0, -90.0, 40.0, -89.5) + line(40.0, -89.5, 40.2, -89.0)[1:]
    f = shared_fraction(Footprint.of(half), Footprint.of(EAST))
    assert 0.35 < f < 0.5  # the diverging leg is longer than the shared one


def test_straight_line_does_not_revisit():
    assert revisit_fraction(Footprint.of(EAST)) == 0.0


def test_out_and_back_revisits_about_half():
    there_and_back = line(40.0, -90.0, 40.0, -89.5) + line(40.0, -89.5, 40.0, -90.0)[1:]
    assert revisit_fraction(Footprint.of(there_and_back)) == pytest.approx(0.5, abs=0.05)


def test_short_loop_within_2km_is_not_out_and_back():
    # A 1.5 km spur and back, as at an interchange, inside a 85 km trip.
    spur = line(40.0, -89.5, 40.0135, -89.5, 20)
    route = line(40.0, -90.0, 40.0, -89.5) + spur[1:] + spur[-2::-1] + line(40.0, -89.5, 40.0, -89.0)[1:]
    assert revisit_fraction(Footprint.of(route)) <= 0.02


def test_midpoint_is_measured_along_the_line():
    # L shape: 10 km north, then 30 km east. Halfway (20 km) is 10 km along the east leg.
    north = line(40.0, -90.0, 40.0899, -90.0, 50)
    east = line(40.0899, -90.0, 40.0899, -90.0 + 30_000 / (111_320 * 0.7655), 150)
    mid = midpoint(north + east[1:])
    assert haversine_m(mid, (40.0899, -90.0)) == pytest.approx(10_000, rel=0.02)


def test_bbox_around_is_west_south_east_north():
    w, s, e, n = bbox_around((40.0, -90.0), 12)
    assert w < -90.0 < e and s < 40.0 < n
    assert haversine_m((s, -90.0), (n, -90.0)) == pytest.approx(24 * 1609.344, rel=0.01)
    assert haversine_m((40.0, w), (40.0, e)) == pytest.approx(24 * 1609.344, rel=0.01)


def test_pick_keeps_fastest_and_two_most_different():
    fast = cand("fast", EAST, 60)
    near_copy = cand("copy", line(40.0001, -90.0, 40.0001, -89.0), 62)
    north = cand("north", line(40.0, -90.0, 40.3, -89.5) + line(40.3, -89.5, 40.0, -89.0)[1:], 80)
    south = cand("south", line(40.0, -90.0, 39.7, -89.5) + line(39.7, -89.5, 40.0, -89.0)[1:], 85)
    kept, rejected = pick([near_copy, fast, north, south])
    assert kept[0].key == "fast" and {c.key for c in kept[1:]} == {"north", "south"}


def test_pick_rejects_near_duplicate():
    kept, rejected = pick([cand("fast", EAST, 60), cand("copy", line(40.0001, -90.0, 40.0001, -89.0), 62)])
    assert [c.key for c in kept] == ["fast"]
    assert rejected[0][1].startswith("shares 100%")


def test_pick_uses_duration_not_provider_order():
    slow = cand("slow", line(40.0, -90.0, 40.3, -89.5) + line(40.3, -89.5, 40.0, -89.0)[1:], 90)
    fast = cand("fast", EAST, 60)
    kept, _ = pick([slow, fast])
    assert kept[0].key == "fast"


def test_pick_drops_routes_over_1_6_times_fastest():
    fast = cand("fast", EAST, 60)
    slow = cand("slow", line(40.0, -90.0, 40.3, -89.5) + line(40.3, -89.5, 40.0, -89.0)[1:], 96.1)
    ok = cand("ok", line(40.0, -90.0, 39.7, -89.5) + line(39.7, -89.5, 40.0, -89.0)[1:], 96)
    kept, rejected = pick([fast, slow, ok])
    assert [c.key for c in kept] == ["fast", "ok"]
    assert "1.6" in dict((c.key, why) for c, why in rejected)["slow"]


def test_pick_drops_critical_notices_and_out_and_back():
    fast = cand("fast", EAST, 60)
    crit = cand("crit", line(40.0, -90.0, 40.3, -89.5) + line(40.3, -89.5, 40.0, -89.0)[1:], 70, critical=True)
    back = cand("back", line(40.0, -90.0, 39.7, -89.5) + line(39.7, -89.5, 39.7, -89.8)[1:]
                + line(39.7, -89.8, 39.7, -89.5)[1:] + line(39.7, -89.5, 40.0, -89.0)[1:], 75)
    kept, rejected = pick([fast, crit, back])
    assert [c.key for c in kept] == ["fast"]
    reasons = dict((c.key, why) for c, why in rejected)
    assert "critical" in reasons["crit"] and "back" in reasons["back"]


def test_pick_with_extra_candidates_respects_already_kept():
    fast = cand("fast", EAST, 60)
    kept, _ = pick([fast])
    again = cand("again", list(EAST), 61)
    other = cand("other", line(40.0, -90.0, 40.3, -89.5) + line(40.3, -89.5, 40.0, -89.0)[1:], 70)
    kept2, rejected = pick([again, other], kept=kept)
    assert [c.key for c in kept2] == ["fast", "other"]
    assert [c.key for c, _ in rejected] == ["again"]


def test_fallback_boxes_follow_the_guide_order():
    fast = cand("fast", EAST, 60)
    alt = cand("alt", line(40.0, -90.0, 40.3, -89.5) + line(40.3, -89.5, 40.0, -89.0)[1:], 70)
    steps = fallback_boxes([fast, alt])
    assert [len(s) for s in steps] == [1, 2, 1, 2]
    w12, _, e12, _ = steps[0][0]
    w20, _, e20, _ = steps[2][0]
    assert (e20 - w20) / (e12 - w12) == pytest.approx(20 / 12)


def _here_candidates(name):
    data = json.loads((FIXTURES / name).read_text())
    out = []
    for r in data["routes"]:
        pts = [p for s in r["sections"] for p in decode_polyline(s["polyline"])]
        out.append(cand(r["id"], pts, sum(s["summary"]["duration"] for s in r["sections"]) / 60))
    return out


def test_chicago_indianapolis_fixture_needs_the_fallback():
    kept, _ = pick(_here_candidates("here_truck_chi_indy_alt6.json"))
    assert len(kept) == 2
    third = _here_candidates("here_truck_chi_indy_avoid_mid.json")
    kept, rejected = pick(third, kept=kept)
    assert len(kept) == 3, rejected


def test_dallas_houston_fixture_gives_three():
    kept, _ = pick(_here_candidates("here_truck_dal_hou_alt6.json"))
    assert len(kept) == 3
