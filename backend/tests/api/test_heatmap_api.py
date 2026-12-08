from datetime import datetime

import pytest
from django.test import Client

from providers.weather import cell_of
from test_analyze import payload, post


def heatmap(analysis_id):
    return Client().post("/api/trips/heatmap", {"analysisId": analysis_id}, content_type="application/json")


def varying(lat, lon, t):
    # Wind depends on place and hour, so a value can be traced back to its cell and time.
    return {"wind_speed_10m": round(lat + (t % 86400) / 3600, 2), "wind_gusts_10m": 0.0,
            "rain": round(-lon / 1000, 3), "showers": 0.0, "snowfall": 0.0}


def test_heatmap_covers_49_hours_on_a_capped_grid(net):
    net.weather.weather = varying
    analysis = post(payload()).json()
    fetched_by_analysis = sum(net.weather.batches)
    res = heatmap(analysis["analysisId"])
    assert res.status_code == 200, res.json()
    data = res.json()
    n = len(data["points"])
    assert data["hours"] == 48
    for k in ("wind", "rain", "snow"):
        assert len(data[k]) == 49 and all(len(row) == n for row in data[k])
    assert data["stats"]["gridPoints"] <= 200
    assert data["stats"]["weatherLocationsFetched"] <= 200
    assert sum(net.weather.batches) - fetched_by_analysis == data["stats"]["weatherLocationsFetched"]
    assert data["thresholds"] == analysis["thresholds"]
    lat = data["lattice"]
    assert lat["count"] == data["stats"]["gridPoints"]
    for lon, la in data["points"][:lat["count"]]:
        r, c = (la - lat["south"]) / lat["dLat"], (lon - lat["west"]) / lat["dLon"]
        assert abs(r - round(r)) < 0.01 and abs(c - round(c)) < 0.01  # points are rounded to 4 decimals


@pytest.mark.parametrize("hour", [0, 13, 48])
def test_value_at_a_known_point_and_hour(net, hour):
    net.weather.weather = varying
    analysis = post(payload()).json()
    data = heatmap(analysis["analysisId"]).json()
    dep = datetime.fromisoformat(analysis["departure"]["utc"].replace("Z", "+00:00")).timestamp()
    i = len(data["points"]) // 2
    lon, lat = data["points"][i]
    clat, clon = cell_of((lat, lon))
    t = dep + hour * 3600
    # Departure is on the hour, so wind needs no interpolation; rain is the hour after.
    assert data["wind"][hour][i] == round(round(clat + (t % 86400) / 3600, 2) * 100)
    assert data["rain"][hour][i] == round(round(-clon / 1000, 3) * 1000)


def test_heatmap_is_cached(net):
    analysis = post(payload()).json()
    heatmap(analysis["analysisId"])
    before = len(net.weather.queries)
    assert heatmap(analysis["analysisId"]).status_code == 200
    assert len(net.weather.queries) == before


def test_expired_analysis(net):
    res = heatmap("0" * 32)
    assert res.status_code == 410
    assert res.json() == {"code": "analysis_expired", "message": "This analysis has expired. Run it again.",
                          "field": "analysisId"}


def test_bad_id_uses_the_error_shape():
    res = Client().post("/api/trips/heatmap", {"analysisId": "../x"}, content_type="application/json")
    assert res.status_code == 400 and res.json()["field"] == "analysisId"


def test_weather_outage_is_an_error(net):
    analysis = post(payload()).json()
    net.weather.fail = [429] * 100
    res = heatmap(analysis["analysisId"])
    assert res.status_code == 503 and res.json()["code"] == "open_meteo_rate_limited"
