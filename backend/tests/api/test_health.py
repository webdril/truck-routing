import django
import pytest

django.setup()

from django.test import Client  # noqa: E402


def test_health_ok():
    res = Client().get("/api/health")
    assert res.status_code == 200
    assert res.json()["status"] == "ok"
    assert set(res.json()) == {"status", "version", "hereConfigured"}


def test_unknown_host_rejected():
    assert Client(HTTP_HOST="evil.example").get("/api/health").status_code == 400


def test_https_header_from_proxy_is_trusted():
    res = Client().get("/api/health", HTTP_X_FORWARDED_PROTO="https")
    assert res.wsgi_request.is_secure()


@pytest.mark.parametrize("method", ["post", "put", "delete"])
def test_health_is_get_only(method):
    assert getattr(Client(), method)("/api/health").status_code == 405
