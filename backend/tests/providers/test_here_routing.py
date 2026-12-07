from datetime import datetime, timezone

import pytest

import providers.http
from conftest import TEST_KEY
from providers.errors import ProviderError
from providers.routing import HereRouting

CHI, INDY = (41.8781, -87.6298), (39.7684, -86.1581)


def make(net):
    return HereRouting(TEST_KEY, providers.http.shared_client())


def call(router, **kw):
    args = dict(gross_kg=36_287, departure_utc=datetime(2026, 12, 9, 14, 0, tzinfo=timezone.utc), alternatives=6)
    return router.routes(CHI, INDY, **{**args, **kw})


def test_sends_truck_weight_speed_cap_and_segment_spans(net):
    call(make(net))
    q = net.here.queries[0]
    assert q["transportMode"] == "truck"
    assert q["vehicle[grossWeight]"] == "36287"
    assert q["vehicle[speedCap]"] == "29.06"
    assert q["spans"] == "duration,length,segmentRef"
    assert q["alternatives"] == "6"
    assert q["departureTime"] == "2026-12-09T14:00:00Z"
    assert "avoid[areas]" not in q


def test_avoid_areas_are_bbox_west_south_east_north_joined_by_bar(net):
    call(make(net), alternatives=0, avoid_boxes=[(-87.1, 40.6, -86.8, 40.9), (-87.5, 41.0, -87.2, 41.3)])
    q = net.here.queries[0]
    assert q["avoid[areas]"] == "bbox:-87.10000,40.60000,-86.80000,40.90000|bbox:-87.50000,41.00000,-87.20000,41.30000"
    assert q["alternatives"] == "0"


def test_converts_routes_to_our_dataclasses(net):
    routes = call(make(net))
    assert len(routes) == 2
    r = routes[0]
    assert sum(s.length_m for s in r.spans) == r.length_m
    assert sum(s.duration_s for s in r.spans) == r.duration_s
    assert len(r.spans) > 100  # segmentRef gives many spans, not one per section
    assert r.length_m / 1609.344 == pytest.approx(185.4, abs=0.2)
    assert r.points[0] == pytest.approx(CHI, abs=0.02)
    assert not r.critical


def test_critical_notice_is_kept(net):
    net.here.alternatives["routes"][1]["sections"][0]["notices"] = [
        {"code": "violatedVehicleRestriction", "severity": "critical", "title": "Weight limit"}]
    routes = call(make(net))
    assert routes[1].critical and routes[1].notices[0].title == "Weight limit"


def test_no_routes_is_a_clear_error(net):
    net.here.alternatives = {"routes": [], "notices": [{"code": "noRouteFound", "title": "Couldn't find a route."}]}
    with pytest.raises(ProviderError) as e:
        call(make(net))
    assert e.value.code == "no_route" and e.value.status == 422


@pytest.mark.parametrize("status,code", [(401, "routing_unavailable"), (403, "routing_unavailable"), (400, "routing_rejected")])
def test_refusals_become_provider_errors_without_the_key(net, status, code):
    net.here.status = status
    with pytest.raises(ProviderError) as e:
        call(make(net))
    assert e.value.code == code
    assert TEST_KEY not in e.value.message and "apiKey" not in e.value.message


def test_429_backs_off_then_gives_a_plain_error(net):
    net.here.status = 429
    with pytest.raises(ProviderError) as e:
        call(make(net))
    assert e.value.code == "here_rate_limited" and e.value.status == 503
    assert len(net.here.queries) > 2  # retried before giving up
    assert sum(net.clock.sleeps) <= 20  # within the deadline


def test_missing_key_is_reported():
    with pytest.raises(ProviderError) as e:
        HereRouting("", None)
    assert e.value.code == "routing_not_configured"
