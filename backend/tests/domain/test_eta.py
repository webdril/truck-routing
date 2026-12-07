import json
import pathlib
from datetime import datetime, timedelta, timezone

import pytest

from domain.eta import (
    Span,
    elapsed_seconds,
    forecast_window,
    local_to_utc,
    precip_stamp,
    to_local,
    weather_at,
)

FIXTURES = pathlib.Path(__file__).parents[1] / "fixtures"
UTC = timezone.utc
HOUR = 3600


def test_elapsed_interpolates_within_spans_not_by_average_speed():
    # 10 km slow (1000 s) then 10 km fast (400 s)
    spans = [Span(length_m=10_000, duration_s=1000), Span(length_m=10_000, duration_s=400)]
    assert elapsed_seconds(spans, 0) == 0
    assert elapsed_seconds(spans, 5_000) == 500
    assert elapsed_seconds(spans, 10_000) == 1000
    assert elapsed_seconds(spans, 15_000) == 1200
    assert elapsed_seconds(spans, 20_000) == 1400


def test_elapsed_clamps_float_overshoot_at_destination():
    spans = [Span(10_000, 1000)]
    assert elapsed_seconds(spans, 10_000.0000001) == 1000
    with pytest.raises(ValueError):
        elapsed_seconds(spans, 10_100)


def test_elapsed_on_real_spans_reaches_route_duration():
    section = json.loads((FIXTURES / "here_truck_chi_indy_alt6.json").read_text())["routes"][0]["sections"][0]
    spans = [Span(s["length"], s["duration"]) for s in section["spans"]]
    total = elapsed_seconds(spans, section["summary"]["length"])
    assert total == section["summary"]["duration"]
    half = elapsed_seconds(spans, section["summary"]["length"] / 2)
    assert 0 < half < total


def test_local_departure_to_utc():
    assert local_to_utc(datetime(2027, 1, 15, 8, 0), "America/Chicago") == datetime(2027, 1, 15, 14, 0, tzinfo=UTC)


def test_nonexistent_local_time_in_spring_gap_is_rejected():
    with pytest.raises(ValueError):
        local_to_utc(datetime(2027, 3, 14, 2, 30), "America/Chicago")


def test_ambiguous_local_time_in_autumn_uses_first_occurrence():
    # 01:30 happens twice on 2027-11-07; the first is CDT (UTC-5).
    assert local_to_utc(datetime(2027, 11, 7, 1, 30), "America/Chicago") == datetime(2027, 11, 7, 6, 30, tzinfo=UTC)


def test_eta_crossing_midnight_time_zone_and_dst():
    # Depart Chicago 23:30 CST on 2027-03-13, drive 10 h, arrive in Denver.
    # Crosses midnight, Central -> Mountain, and the 2027-03-14 spring-forward.
    departure = local_to_utc(datetime(2027, 3, 13, 23, 30), "America/Chicago")
    arrival = departure + timedelta(hours=10)
    local, abbr = to_local(arrival, "America/Denver")
    assert (local.date().isoformat(), local.hour, local.minute, abbr) == ("2027-03-14", 9, 30, "MDT")  # 15:30 UTC, UTC-6 after spring-forward
    start, start_abbr = to_local(departure, "America/Chicago")
    assert (start.hour, start_abbr) == (23, "CST")


def test_to_local_rejects_naive_datetime():
    with pytest.raises(ValueError):
        to_local(datetime(2027, 1, 1, 0, 0), "America/Chicago")


T0 = 1_800_000_000 - (1_800_000_000 % HOUR)  # an exact hour, as unix time


@pytest.mark.parametrize("offset_min,expected_stamp", [(0, T0 + HOUR), (20, T0 + HOUR), (59, T0 + HOUR), (60, T0 + 2 * HOUR)])
def test_precip_uses_hour_being_driven_into(offset_min, expected_stamp):
    assert precip_stamp(T0 + offset_min * 60) == expected_stamp


SERIES = {
    "time": [T0, T0 + HOUR, T0 + 2 * HOUR],
    "wind_speed_10m": [10.0, 20.0, 40.0],
    "wind_gusts_10m": [15.0, 30.0, 50.0],
    "rain": [0.0, 0.10, 0.30],
    "showers": [0.0, 0.05, 0.02],
    "snowfall": [0.0, 0.2, 0.0],
}


def test_weather_at_1400():
    w = weather_at(T0, SERIES)
    assert w.wind_mph == 10.0
    assert w.gust_mph == 15.0
    assert w.rain_in == pytest.approx(0.15)  # 15:00 stamp: rain + showers
    assert w.snow_in == 0.2


def test_weather_at_1420():
    w = weather_at(T0 + 20 * 60, SERIES)
    assert w.wind_mph == pytest.approx(10 + 10 / 3)  # instant value, linear
    assert w.gust_mph == pytest.approx(15 + 15 / 3)
    assert w.rain_in == pytest.approx(0.15)
    assert w.snow_in == 0.2


def test_weather_missing_or_out_of_range_is_none():
    gap = {**SERIES, "rain": [0.0, None, 0.3]}
    assert weather_at(T0 + 20 * 60, gap).rain_in is None
    late = weather_at(T0 + 2 * HOUR + 60, SERIES)  # needs the 03:00 stamp, not in the series
    assert late.rain_in is None and late.wind_mph is None


def test_forecast_window_covers_trip_slider_and_one_extra_hour():
    departure = datetime(2027, 1, 15, 14, 20, tzinfo=UTC)
    start, end = forecast_window(departure, last_arrival=departure + timedelta(hours=30))
    assert start == datetime(2027, 1, 15, 14, 0, tzinfo=UTC)
    assert end == datetime(2027, 1, 17, 16, 0, tzinfo=UTC)  # ceil(dep + 48 h) = 15:00, plus 1 h


def test_forecast_window_long_trip_beyond_slider():
    departure = datetime(2027, 1, 15, 14, 0, tzinfo=UTC)
    _, end = forecast_window(departure, last_arrival=departure + timedelta(hours=60))
    assert end == datetime(2027, 1, 18, 3, 0, tzinfo=UTC)  # 02:00 already on the hour, plus 1 h
