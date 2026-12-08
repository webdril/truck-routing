from django.test import Client


def test_places_returns_suggestions(net):
    res = Client().get("/api/places", {"q": "Chic"})
    assert res.status_code == 200
    first = res.json()["results"][0]
    assert first["label"] == "Chicago, IL, United States" and {"id", "lat", "lon"} <= set(first)
    assert first["timeZone"] == "America/Chicago"


def test_places_are_cached(net):
    Client().get("/api/places", {"q": "Chic"})
    Client().get("/api/places", {"q": "  chic "})
    assert len(net.here.queries) == 1


def test_short_query_uses_the_error_shape(net):
    res = Client().get("/api/places", {"q": "C"})
    assert res.status_code == 400
    assert res.json() == {"code": "invalid_input", "message": "Type between 2 and 120 characters.", "field": "q"}


def test_provider_failure_is_shown_not_hidden(net):
    net.here.status = 500
    res = Client().get("/api/places", {"q": "Chic"})
    assert res.status_code == 502
    assert set(res.json()) == {"code", "message"}
    assert "test-here-key" not in res.content.decode()


def test_rate_limit_uses_the_client_ip_from_caddy(net):
    a = Client(HTTP_X_FORWARDED_FOR="203.0.113.7")
    statuses = [a.get("/api/places", {"q": f"Chic{i}"}).status_code for i in range(121)]
    assert statuses[:120] == [200] * 120 and statuses[120] == 429
    res = a.get("/api/places", {"q": "Chic"})
    assert res.json()["code"] == "rate_limited" and res.has_header("Retry-After")
    # Another client behind the same proxy has its own budget.
    assert Client(HTTP_X_FORWARDED_FOR="198.51.100.9").get("/api/places", {"q": "Chic"}).status_code == 200


def test_unknown_api_path_uses_the_error_shape():
    res = Client().get("/api/nope")
    assert res.status_code == 404 and res.json()["code"] == "not_found"
