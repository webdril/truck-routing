import io
import logging

from django.test import Client

from config.log_filters import RedactSecrets
from conftest import TEST_KEY
from test_analyze import payload, post
from trips import services

HERE_URL = f"https://router.hereapi.com/v8/routes?transportMode=truck&apiKey={TEST_KEY}&alternatives=6"


def console_output(monkeypatch):
    """The app's own log handler, writing to a buffer for the test."""
    handler = next(h for h in logging.getLogger().handlers if any(isinstance(f, RedactSecrets) for f in h.filters))
    buffer = io.StringIO()
    monkeypatch.setattr(handler, "stream", buffer)
    return buffer


def test_key_in_a_message_or_its_arguments_is_redacted(monkeypatch):
    out = console_output(monkeypatch)
    logging.getLogger("providers.routing").error("failed: %s", HERE_URL)
    logging.getLogger("anything").warning(f"key {TEST_KEY} and apikey=other-secret")
    text = out.getvalue()
    assert TEST_KEY not in text and "other-secret" not in text
    assert "apiKey=[redacted]" in text


def test_unexpected_error_with_a_here_url_is_redacted_in_the_log_and_hidden_from_the_user(monkeypatch, net):
    out = console_output(monkeypatch)

    def boom(*args, **kwargs):
        raise RuntimeError(f"GET {HERE_URL} failed")

    monkeypatch.setattr(services, "analyze", boom)
    res = post(payload())
    assert res.status_code == 500
    assert res.json() == {"code": "internal_error", "message": "Something went wrong on our side. Try again."}
    text = out.getvalue()
    assert "RuntimeError" in text  # the traceback is logged...
    assert TEST_KEY not in text  # ...without the key
    assert TEST_KEY not in res.content.decode()


def test_provider_failures_never_log_the_url(monkeypatch, net):
    out = console_output(monkeypatch)
    net.here.status = 503
    post(payload())
    net.here.status = 401
    post(payload())
    Client().get("/api/places", {"q": "Chic"})
    text = out.getvalue()
    assert "HERE" in text and TEST_KEY not in text and "hereapi.com" not in text


def test_httpx_does_not_log_request_urls():
    assert logging.getLogger("httpx").getEffectiveLevel() >= logging.WARNING
