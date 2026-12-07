import threading
from datetime import datetime, timezone

import httpx
import pytest
from django.core.cache import cache

import providers.http
from conftest import fixture_json
from providers.errors import ProviderError
from providers.weather import CachedWeather, OpenMeteo, cell_of

START = datetime(2026, 12, 8, 0, tzinfo=timezone.utc)
END = datetime(2026, 12, 9, 23, tzinfo=timezone.utc)


def meteo(net=None):
    return OpenMeteo(providers.http.shared_client())


def test_parses_saved_batch_fixture(monkeypatch):
    body = fixture_json("open_meteo_batch_3pts_48h.json")
    monkeypatch.setattr(providers.http, "_client", httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(200, json=body))))
    series = meteo().hourly([(41.88, -87.63), (40.8, -86.9), (39.77, -86.16)], START, END)
    assert len(series) == 3
    assert series[0]["time"][:2] == [1796601600, 1796605200]
    assert series[0]["wind_speed_10m"][:2] == [11.2, 12.4]


def test_saved_400_reason_is_shown(monkeypatch):
    body = fixture_json("open_meteo_error_400.json")
    monkeypatch.setattr(providers.http, "_client", httpx.Client(transport=httpx.MockTransport(
        lambda r: httpx.Response(400, json=body))))
    with pytest.raises(ProviderError) as e:
        meteo().hourly([(41.88, -87.63)], START, END)
    assert e.value.code == "weather_unavailable" and "Forecast days is invalid" in e.value.message


def test_request_asks_for_our_units_and_window(net):
    meteo().hourly([(41.88, -87.63)], START, END)
    q = net.weather.queries[0]
    assert q["wind_speed_unit"] == "mph" and q["precipitation_unit"] == "inch"
    assert q["timeformat"] == "unixtime" and q["timezone"] == "GMT"
    assert (q["start_hour"], q["end_hour"]) == ("2026-12-08T00:00", "2026-12-09T23:00")
    assert q["hourly"] == "wind_speed_10m,wind_gusts_10m,rain,showers,snowfall"


def test_unexpected_units_are_refused(net):
    net.weather.units = {**net.weather.units, "wind_speed_10m": "km/h"}
    with pytest.raises(ProviderError, match="units"):
        meteo().hourly([(41.88, -87.63)], START, END)


def test_batches_of_100_with_at_most_3_at_once(net, monkeypatch):
    lock, live, peak = threading.Lock(), [0], [0]
    inner = net.weather.__call__

    def tracking(request):
        with lock:
            live[0] += 1
            peak[0] = max(peak[0], live[0])
        try:
            threading.Event().wait(0.02)
            return inner(request)
        finally:
            with lock:
                live[0] -= 1

    monkeypatch.setattr(providers.http, "_client", httpx.Client(transport=httpx.MockTransport(
        lambda r: tracking(r))))
    points = [(30 + i * 0.05, -100.0) for i in range(450)]
    series = meteo().hourly(points, START, END)
    assert len(series) == 450
    assert sorted(net.weather.batches) == [50, 100, 100, 100, 100]
    assert peak[0] <= 3


def test_429_retries_then_succeeds(net):
    net.weather.fail = [429, 429]
    assert len(meteo().hourly([(41.88, -87.63)], START, END)) == 1
    assert len(net.clock.sleeps) == 2


def test_persistent_429_gives_a_plain_error(net):
    net.weather.fail = [429] * 100
    with pytest.raises(ProviderError) as e:
        meteo().hourly([(41.88, -87.63)], START, END)
    assert e.value.code == "open_meteo_rate_limited" and e.value.status == 503


def test_cells_are_rounded_to_0_05_degrees():
    assert cell_of((41.8781, -87.6298)) == (41.90, -87.65)
    assert cell_of((41.874, -87.624)) == (41.85, -87.60)


def test_points_in_one_cell_are_fetched_once_and_then_cached(net):
    weather = CachedWeather(meteo(), cache)
    pts = [(41.8781, -87.6298), (41.8790, -87.6310), (39.7684, -86.1581)]
    found, stats = weather.for_points(pts, START, END)
    assert stats == {"locations": 2, "fetched": 2, "fetchMs": stats["fetchMs"]}
    assert found[pts[0]] is found[pts[1]]
    _, again = weather.for_points(pts, START, END)
    assert again["fetched"] == 0 and len(net.weather.queries) == 1


def test_missing_values_stay_none(net):
    net.weather.weather = lambda lat, lon, t: {"wind_speed_10m": None, "wind_gusts_10m": None,
                                               "rain": 0.0, "showers": 0.0, "snowfall": 0.0}
    s = meteo().hourly([(41.88, -87.63)], START, END)[0]
    assert s["wind_speed_10m"][0] is None
