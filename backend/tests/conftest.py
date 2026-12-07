import os

os.environ.setdefault("DJANGO_SETTINGS_MODULE", "config.settings")
os.environ.setdefault("SECRET_KEY", "test-secret")
os.environ.setdefault("ALLOWED_HOSTS", "testserver,example.test")
os.environ.setdefault("DEBUG", "0")

import json  # noqa: E402
import pathlib  # noqa: E402
import urllib.parse  # noqa: E402
from datetime import datetime, timezone  # noqa: E402

import django  # noqa: E402

django.setup()

import httpx  # noqa: E402
import pytest  # noqa: E402
from django.conf import settings  # noqa: E402
from django.core.cache import cache  # noqa: E402

import providers.http  # noqa: E402

FIXTURES = pathlib.Path(__file__).parent / "fixtures"
TEST_KEY = "test-here-key-0123456789"


def fixture_json(name):
    return json.loads((FIXTURES / name).read_text())


class FakeClock:
    """Stands in for the retry loop's clock: sleeping advances time instantly."""

    def __init__(self):
        self.now = 0.0
        self.sleeps = []

    def monotonic(self):
        return self.now

    def sleep(self, seconds):
        self.sleeps.append(seconds)
        self.now += seconds


def calm(lat, lon, t):
    return {"wind_speed_10m": 10.0, "wind_gusts_10m": 18.0, "rain": 0.0, "showers": 0.0, "snowfall": 0.0}


class FakeOpenMeteo:
    """Answers Open-Meteo forecast requests for any locations and hours, from `weather(lat, lon, t)`."""

    def __init__(self):
        self.weather = calm
        self.units = {"time": "unixtime", "wind_speed_10m": "mp/h", "wind_gusts_10m": "mp/h",
                      "rain": "inch", "showers": "inch", "snowfall": "inch"}
        self.fail = []  # responses to return before succeeding, e.g. [429, 429]
        self.batches = []  # number of locations in each request
        self.queries = []

    def __call__(self, request):
        q = dict(urllib.parse.parse_qsl(request.url.query.decode()))
        self.queries.append(q)
        if self.fail:
            status = self.fail.pop(0)
            return httpx.Response(status, json={"error": True, "reason": "Too many requests"})
        lats = [float(v) for v in q["latitude"].split(",")]
        lons = [float(v) for v in q["longitude"].split(",")]
        self.batches.append(len(lats))
        start = int(datetime.strptime(q["start_hour"], "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc).timestamp())
        end = int(datetime.strptime(q["end_hour"], "%Y-%m-%dT%H:%M").replace(tzinfo=timezone.utc).timestamp())
        hours = list(range(start, end + 1, 3600))
        items = []
        for lat, lon in zip(lats, lons):
            rows = [self.weather(lat, lon, t) for t in hours]
            hourly = {"time": hours, **{k: [r[k] for r in rows] for k in rows[0]}}
            items.append({"latitude": lat + 0.0012, "longitude": lon - 0.0021, "hourly_units": self.units,
                          "hourly": hourly})
        # Open-Meteo answers a single location with an object, several with an array.
        return httpx.Response(200, json=items[0] if len(items) == 1 else items)


class FakeHere:
    """Answers HERE routing with the Chicago to Indianapolis fixtures and autosuggest with its fixture."""

    def __init__(self):
        self.alternatives = fixture_json("here_truck_chi_indy_alt6.json")
        self.avoided = fixture_json("here_truck_chi_indy_avoid_mid.json")
        self.autosuggest = fixture_json("here_autosuggest_chic.json")
        self.queries = []
        self.status = 200

    def __call__(self, request):
        q = dict(urllib.parse.parse_qsl(request.url.query.decode()))
        self.queries.append(q)
        if self.status != 200:
            return httpx.Response(self.status, json={"title": "Simulated failure", "status": self.status})
        if request.url.host.startswith("autosuggest"):
            return httpx.Response(200, json=self.autosuggest)
        return httpx.Response(200, json=self.avoided if "avoid[areas]" in q else self.alternatives)


class FakeNetwork:
    def __init__(self):
        self.here = FakeHere()
        self.weather = FakeOpenMeteo()
        self.clock = FakeClock()

    def __call__(self, request):
        host = request.url.host
        if host.endswith("hereapi.com"):
            return self.here(request)
        if host == "api.open-meteo.com":
            return self.weather(request)
        raise AssertionError(f"unexpected request to {host}")

    def client(self):
        return httpx.Client(transport=httpx.MockTransport(self))


def _deny(request):
    raise AssertionError(f"tests must not reach the network ({request.url.host})")


@pytest.fixture(autouse=True)
def _isolated(monkeypatch):
    """No test reaches the network, and each starts with an empty cache."""
    cache.clear()
    monkeypatch.setattr(settings, "HERE_API_KEY", TEST_KEY)
    monkeypatch.setattr(providers.http, "_client", httpx.Client(transport=httpx.MockTransport(_deny)))
    yield
    cache.clear()


@pytest.fixture
def net(monkeypatch):
    fake = FakeNetwork()
    monkeypatch.setattr(providers.http, "_client", fake.client())
    monkeypatch.setattr(providers.http, "_sleep", fake.clock.sleep)
    monkeypatch.setattr(providers.http, "_clock", fake.clock.monotonic)
    return fake
