import json
import pathlib

import pytest

from domain.risk import Level, classify, effective_thresholds

CASES = json.loads((pathlib.Path(__file__).parents[3] / "shared" / "risk_cases.json").read_text())["cases"]


@pytest.mark.parametrize("case", CASES, ids=lambda c: f"w{c['wind']}-r{c['rain']}-s{c['snow']}-l{c['load']}")
def test_required_cases(case):
    result = classify(case["wind"], case["rain"], case["snow"], case["load"])
    assert result.level == Level[case["level"].upper()]
    if "cause" in case:
        assert result.cause == case["cause"]
    if "loadRule" in case:
        assert result.load_rule_applied is case["loadRule"]


@pytest.mark.parametrize("wind,level", [(34.6, Level.MODERATE), (44.99, Level.HIGH), (54.99, Level.SEVERE)])
def test_wind_is_continuous_and_unrounded(wind, level):
    assert classify(wind, 0, 0, 10_000).level == level


@pytest.mark.parametrize("rain,level", [(0.0999, Level.LOW), (0.10, Level.MODERATE), (0.50, Level.SEVERE)])
def test_rain_shared_endpoints_go_to_higher_level(rain, level):
    assert classify(0, rain, 0, 10_000).level == level


@pytest.mark.parametrize("snow,level", [(0.49, Level.LOW), (0.5, Level.MODERATE), (1.0, Level.HIGH), (2.0, Level.SEVERE)])
def test_snow_shared_endpoints_go_to_higher_level(snow, level):
    assert classify(0, 0, snow, 10_000).level == level


def test_unraised_wind_reports_no_load_rule():
    result = classify(38, 0, 0, 40_000)
    assert (result.level, result.cause, result.load_rule_applied) == (Level.HIGH, "wind", False)


def test_load_rule_cause_is_reported_with_values():
    result = classify(38, 0, 0, 42_000)
    assert result.level == Level.SEVERE
    assert result.load_rule_applied
    assert result.wind_level == Level.SEVERE  # wind after the load rule


@pytest.mark.parametrize("missing", [(None, 0, 0), (0, None, 0), (0, 0, None)])
def test_missing_weather_is_unknown_not_low(missing):
    result = classify(*missing, 10_000)
    assert result.level is None
    assert result.cause == "missing"


def test_effective_thresholds_reflect_load():
    light = effective_thresholds(30_000)
    heavy = effective_thresholds(40_001)
    assert light["wind"]["no_travel"] == 55
    assert heavy["wind"]["no_travel"] == 45
    assert heavy["wind"]["severe"] == 35
    assert light["wind"]["severe"] == 45
    assert light["rain"] == {"moderate": 0.10, "high": 0.25, "severe": 0.50, "no_travel_above": 1.00}


def test_shared_thresholds_file_matches_python():
    from domain.risk import effective_thresholds
    shared = json.loads((pathlib.Path(__file__).parents[3] / "shared" / "risk_thresholds.json").read_text())["byLoad"]
    assert {int(k) for k in shared} == {c["load"] for c in CASES}
    for load, thresholds in shared.items():
        assert thresholds == effective_thresholds(int(load))
