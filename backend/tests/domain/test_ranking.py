import pytest

from domain.ranking import CheckpointRisk, RouteInput, rank, summarize
from domain.risk import Level

L, M, H, S, N = Level.LOW, Level.MODERATE, Level.HIGH, Level.SEVERE, Level.NO_TRAVEL


def route(name, minutes, *segments):
    return RouteInput(route_id=name.lower(), name=f"Route {name}", duration_s=minutes * 60,
                      checkpoints=[CheckpointRisk(level, miles) for level, miles in segments])


def test_summary_miles_and_weighted_average():
    s = summarize(route("A", 60, (L, 30), (H, 10), (S, 10)))
    assert s.miles_by_level[L] == 30 and s.high_miles == 10 and s.severe_miles == 10
    assert s.average_risk == pytest.approx((0 * 30 + 2 * 10 + 3 * 10) / 50)
    assert not s.blocked and s.no_travel_miles == 0


def test_unknown_level_cannot_be_ranked():
    with pytest.raises(ValueError):
        summarize(route("A", 60, (L, 10), (None, 5)))


def test_fewest_severe_miles_decides():
    a = route("A", 100, (S, 75), (L, 25))
    b = route("B", 142, (H, 100))
    result = rank([a, b])
    assert result.recommended.name == "Route B"
    assert result.reason == "0 Severe miles, against 75 on Route A. Adds 42 minutes."


def test_fewest_high_miles_decides_when_severe_ties():
    a = route("A", 90, (H, 40), (L, 60))
    b = route("B", 100, (H, 10), (M, 90))
    result = rank([a, b])
    assert result.recommended.name == "Route B"
    assert result.reason == "10 High miles, against 40 on Route A. Adds 10 minutes."


def test_lowest_average_risk_decides_when_high_ties():
    a = route("A", 90, (H, 10), (M, 90))
    b = route("B", 120, (H, 10), (L, 90))
    result = rank([a, b])
    assert result.recommended.name == "Route B"
    assert result.reason == "Average risk 0.20, against 1.10 on Route A. Adds 30 minutes."


def test_shortest_time_decides_when_risk_ties():
    a = route("A", 150, (M, 100))
    b = route("B", 75, (M, 100))
    result = rank([a, b])
    assert result.recommended.name == "Route B"
    assert result.reason == "Same risk as Route A. 1 h 15 min faster."


def test_rounding_keeps_noise_from_deciding():
    a = route("A", 100, (S, 10.04), (L, 90))
    b = route("B", 90, (S, 10.01), (L, 90.03))
    result = rank([a, b])
    assert result.recommended.name == "Route B"  # severe ties at 10.0, average ties at 0.30, time decides


def test_one_blocked_route_is_never_recommended():
    a = route("A", 60, (N, 1), (L, 99))  # fewest Severe miles, but blocked
    b = route("B", 90, (S, 40), (L, 60))
    result = rank([a, b])
    assert result.recommended.name == "Route B"
    assert [s.name for s in result.ordered] == ["Route B", "Route A"]
    assert result.ordered[1].blocked
    assert not result.all_blocked
    assert result.reason == "Route A has No Travel stretches. Adds 30 minutes."


def test_all_routes_blocked_recommends_none():
    a = route("A", 60, (N, 30), (L, 70))
    b = route("B", 90, (N, 5), (S, 20), (L, 75))
    c = route("C", 80, (N, 5), (H, 20), (L, 75))
    result = rank([a, b, c])
    assert result.recommended is None
    assert result.all_blocked
    assert result.reason == "Do not depart at this time. Every route has No Travel stretches."
    assert [s.name for s in result.ordered] == ["Route C", "Route B", "Route A"]


def test_single_route():
    result = rank([route("A", 60, (L, 50))])
    assert result.recommended.name == "Route A"
    assert result.reason == "The only route found."


def test_full_order_of_three():
    a = route("A", 60, (S, 5), (L, 95))
    b = route("B", 70, (H, 5), (L, 95))
    c = route("C", 50, (S, 50), (L, 50))
    assert [s.name for s in rank([a, b, c]).ordered] == ["Route B", "Route A", "Route C"]


def test_time_in_the_reason_matches_the_rounded_durations_shown():
    # 9 h 4 min 40 s shows as 9 h 5 min and 9 h 46 min 20 s as 9 h 46 min: 41 minutes apart on screen,
    # although the exact difference (41 min 40 s) would round to 42.
    a = RouteInput("a", "Route A", 9 * 3600 + 4 * 60 + 40, [CheckpointRisk(Level.SEVERE, 10)])
    b = RouteInput("b", "Route B", 9 * 3600 + 46 * 60 + 20, [CheckpointRisk(Level.LOW, 10)])
    assert rank([a, b]).reason == "0 Severe miles, against 10 on Route A. Adds 41 minutes."


def test_durations_equal_to_the_minute_are_not_called_faster():
    a = RouteInput("a", "Route A", 9 * 3600 + 4 * 60 + 40, [CheckpointRisk(Level.LOW, 10)])
    b = RouteInput("b", "Route B", 9 * 3600 + 4 * 60 + 50, [CheckpointRisk(Level.LOW, 10)])
    result = rank([a, b])
    assert result.recommended.route_id == "a"
    assert result.reason == "Same risk and time as Route B."
