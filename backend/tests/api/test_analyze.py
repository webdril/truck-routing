from datetime import datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from django.core.cache import cache
from django.test import Client

CHICAGO = {"label": "Chicago, IL", "lat": 41.8781, "lon": -87.6298}
INDY = {"label": "Indianapolis, IN", "lat": 39.7684, "lon": -86.1581}


def tomorrow_8am():
    local = datetime.now(ZoneInfo("America/Chicago")) + timedelta(days=1)
    return local.strftime("%Y-%m-%dT08:00")


def payload(**kw):
    return {"origin": CHICAGO, "destination": INDY, "departure": tomorrow_8am(),
            "loadLb": 42_000, "intervalMiles": 25, **kw}


def post(body, **headers):
    return Client(**headers).post("/api/trips/analyze", body, content_type="application/json")


def test_short_trip_gets_three_routes_using_the_fallback(net):
    res = post(payload())
    assert res.status_code == 200, res.json()
    data = res.json()
    assert len(data["routes"]) == 3
    assert data["stats"]["hereCalls"] == 2
    assert "avoid[areas]" in net.here.queries[1] and net.here.queries[1]["alternatives"] == "0"
    assert data["recommendation"]["routeId"] == data["routes"][0]["id"]
    assert data["routes"][0]["recommended"] and data["routes"][0]["rank"] == 1
    assert data["notes"] == []
    assert cache.get(f"analysis:{data['analysisId']}") is not None


def test_departure_is_resolved_in_the_origin_zone(net):
    data = post(payload(departure="2030-01-01T08:00")).json()  # past the forecast: rejected below
    assert data["code"] == "departure_beyond_forecast"
    data = post(payload()).json()
    dep = data["departure"]
    assert dep["timeZone"] == "America/Chicago" and dep["abbreviation"] in ("CST", "CDT")
    assert dep["local"].startswith(tomorrow_8am())


def test_checkpoints_cover_the_route_and_use_local_zones(net):
    data = post(payload()).json()
    for route in data["routes"]:
        cps = route["checkpoints"]
        assert sum(c["representedMiles"] for c in cps) == pytest.approx(route["distanceMiles"], abs=0.1)
        assert sum(route["milesByLevel"].values()) == pytest.approx(route["distanceMiles"], abs=0.1)
        assert cps[0]["miles"] == 0 and cps[0]["eta"]["utc"] == data["departure"]["utc"]
        assert cps[-1]["eta"]["utc"] == route["arrival"]["utc"]
        assert cps[-1]["eta"]["timeZone"] == "America/Indiana/Indianapolis"
        assert len(route["geometry"]) == len(route["vertexMiles"]) > 10
        assert route["vertexMiles"][-1] == pytest.approx(route["distanceMiles"], abs=0.1)


def test_weather_is_matched_to_each_eta(net):
    # Wind rises 1 mph per hour from the window start; rain only in the hour stamped 2 h after departure.
    data0 = post(payload()).json()
    dep = int(datetime.fromisoformat(data0["departure"]["utc"].replace("Z", "+00:00")).timestamp())
    cache.clear()
    net.weather.weather = lambda lat, lon, t: {
        "wind_speed_10m": (t - dep) / 3600, "wind_gusts_10m": 0.0,
        "rain": 0.3 if t == dep + 2 * 3600 else 0.0, "showers": 0.0, "snowfall": 0.0}
    data = post(payload()).json()
    for cp in data["routes"][0]["checkpoints"]:
        eta = datetime.fromisoformat(cp["eta"]["utc"].replace("Z", "+00:00")).timestamp()
        assert cp["weather"]["windMph"] == pytest.approx((eta - dep) / 3600, abs=0.05)
        in_rain_hour = dep + 3600 <= eta < dep + 2 * 3600
        assert cp["weather"]["rainIn"] == (0.3 if in_rain_hour else 0.0)
        assert cp["level"] == ("high" if in_rain_hour else "low")


def test_load_rule_is_explained(net):
    net.weather.weather = lambda lat, lon, t: {"wind_speed_10m": 38.0, "wind_gusts_10m": 50.0,
                                               "rain": 0.0, "showers": 0.0, "snowfall": 0.0}
    cp = post(payload()).json()["routes"][0]["checkpoints"][0]
    assert cp["level"] == "severe" and cp["loadRuleApplied"]
    assert cp["summary"] == "Severe: 38.0 mph wind with a 42,000 lb load"


def test_all_routes_blocked_recommends_none(net):
    net.weather.weather = lambda lat, lon, t: {"wind_speed_10m": 50.0, "wind_gusts_10m": 60.0,
                                               "rain": 0.0, "showers": 0.0, "snowfall": 0.0}
    data = post(payload()).json()
    assert data["recommendation"]["routeId"] is None and data["recommendation"]["allBlocked"]
    assert data["recommendation"]["reason"].startswith("Do not depart")
    assert all(r["blocked"] and not r["recommended"] for r in data["routes"])


def test_missing_weather_fails_instead_of_guessing(net):
    net.weather.weather = lambda lat, lon, t: {"wind_speed_10m": None, "wind_gusts_10m": None,
                                               "rain": None, "showers": None, "snowfall": None}
    res = post(payload())
    assert res.status_code == 502
    assert res.json()["code"] == "weather_missing" and "routes" not in res.json()


def test_weather_outage_is_an_error_not_made_up_data(net):
    net.weather.fail = [429] * 100
    res = post(payload())
    assert res.status_code == 503 and res.json()["code"] == "open_meteo_rate_limited"


def test_routing_outage_is_an_error(net):
    net.here.status = 503
    res = post(payload())
    assert res.status_code == 502 and res.json()["code"] == "here_unavailable"


def test_fewer_than_three_routes_says_why(net):
    net.here.avoided = {"routes": [], "notices": [{"code": "noRouteFound"}]}
    data = post(payload()).json()
    assert len(data["routes"]) == 2
    assert data["stats"]["hereCalls"] == 5  # the initial call and at most 4 avoid-area calls
    assert data["notes"][0].startswith("Only 2 distinct truck routes found.")


def test_overweight_note(net):
    assert "overweight permit" in " ".join(post(payload(loadLb=45_001)).json()["notes"])


@pytest.mark.parametrize("change,field,code", [
    ({"loadLb": 0}, "loadLb", "invalid_input"),
    ({"loadLb": 80_001}, "loadLb", "invalid_input"),
    ({"intervalMiles": 30}, "intervalMiles", "invalid_input"),
    ({"departure": "2026-12-09T08:00-06:00"}, "departure", "invalid_input"),
    ({"departure": "2020-01-01T08:00"}, "departure", "departure_in_past"),
    ({"destination": {**CHICAGO, "lat": 41.8785}}, "destination", "invalid_input"),
    ({"origin": {**CHICAGO, "lat": 95}}, "origin.lat", "invalid_input"),
])
def test_invalid_input_uses_the_error_shape(net, change, field, code):
    res = post(payload(**change))
    assert res.status_code == 400
    body = res.json()
    assert set(body) == {"code", "message", "field"} and body["field"] == field and body["code"] == code
    assert net.here.queries == []  # rejected before any provider call


def test_missing_field_and_bad_json():
    res = post({"origin": CHICAGO})
    assert res.status_code == 400 and res.json()["field"] == "destination"
    res = Client().post("/api/trips/analyze", "{nope", content_type="application/json")
    assert res.status_code == 400 and res.json()["code"] == "parse_error"


def test_analyze_rate_limit(net):
    statuses = [post({"origin": CHICAGO}, HTTP_X_FORWARDED_FOR="203.0.113.8").status_code for _ in range(11)]
    assert statuses[:10] == [400] * 10 and statuses[10] == 429


def test_departure_plus_duration_shown_equals_arrival_shown(net):
    # HERE durations have seconds (e.g. 9 h 4 min 40 s); every displayed time rounds half up to the
    # minute, so the arithmetic a driver does on screen adds up. Weather uses the exact times.
    data = post(payload()).json()
    dep_local = datetime.fromisoformat(data["departure"]["local"])
    dep_utc = datetime.fromisoformat(data["departure"]["utc"].replace("Z", "+00:00"))
    seconds_seen = set()
    for route in data["routes"]:
        shown = (datetime.fromisoformat(route["arrival"]["local"]) - dep_local).total_seconds() / 60
        assert shown == (route["durationSeconds"] / 60 + 0.5) // 1, route["name"]
        for cp in route["checkpoints"]:
            exact = (datetime.fromisoformat(cp["eta"]["utc"].replace("Z", "+00:00")) - dep_utc).total_seconds()
            seconds_seen.add(exact % 60)
            assert (datetime.fromisoformat(cp["eta"]["local"]) - dep_local).total_seconds() / 60 == (exact / 60 + 0.5) // 1
    assert len(seconds_seen) > 10  # the ETAs really have seconds, so rounding was exercised


@pytest.mark.parametrize("change,field,message", [
    ({"destination": {**CHICAGO, "lat": 41.8785}}, "destination", "Origin and destination are the same place."),
    ({"departure": "2020-01-01T08:00"}, "departure", "Departure is in the past. Choose a time from now on."),
    ({"departure": "2030-01-01T08:00"}, "departure", "Weather forecasts reach 16 days ahead. Choose a departure no later than"),
    ({"loadLb": 0}, "loadLb", "Cargo weight must be above 0 lb."),
    ({"loadLb": 90_000}, "loadLb", "Cargo weight can be at most 80,000 lb."),
    ({"loadLb": "heavy"}, "loadLb", "Enter the cargo weight in pounds."),
])
def test_input_messages_are_plain(net, change, field, message):
    body = post(payload(**change)).json()
    assert body["field"] == field and body["message"].startswith(message)


def test_no_road_route_message(net):
    net.here.alternatives = {"routes": [], "notices": [{"code": "noRouteFound"}]}
    res = post(payload())
    assert res.status_code == 422
    assert res.json() == {"code": "no_route", "message": "No truck route was found between these places. Check that both can be reached by road."}
