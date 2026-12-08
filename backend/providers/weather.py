"""Hourly weather. Interface, the Open-Meteo implementation, and a cache that rounds points to
0.05-degree cells (about 3 miles) so each cell is fetched once, even across overlapping routes."""

import logging
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor
from typing import Protocol

from .errors import ProviderError
from .http import send
from .types import HourlySeries

log = logging.getLogger(__name__)

CELL_DEG = 0.05
BATCH_SIZE = 100
MAX_PARALLEL = 3
CACHE_SECONDS = 30 * 60
VARIABLES = ("wind_speed_10m", "wind_gusts_10m", "rain", "showers", "snowfall")
# Checked against a live call on 2026-12-07: wind comes back as "mp/h", not "mph".
EXPECTED_UNITS = {"time": "unixtime", "wind_speed_10m": "mp/h", "wind_gusts_10m": "mp/h",
                  "rain": "inch", "showers": "inch", "snowfall": "inch"}


class WeatherProvider(Protocol):
    def hourly(self, locations, start_utc, end_utc):
        """[HourlySeries] in the order of `locations` [(lat, lon)], for whole UTC hours start..end."""


def _hour(dt):
    return dt.strftime("%Y-%m-%dT%H:%M")


class OpenMeteo:
    URL = "https://api.open-meteo.com/v1/forecast"

    def __init__(self, client, *, deadline_s=25.0):
        self._client = client
        self._deadline_s = deadline_s
        self.requests = 0

    def hourly(self, locations, start_utc, end_utc):
        batches = [locations[i:i + BATCH_SIZE] for i in range(0, len(locations), BATCH_SIZE)]
        if len(batches) <= 1:
            results = [self._batch(b, start_utc, end_utc) for b in batches]
        else:
            with ThreadPoolExecutor(max_workers=MAX_PARALLEL) as pool:
                results = list(pool.map(lambda b: self._batch(b, start_utc, end_utc), batches))
        return [series for batch in results for series in batch]

    def _batch(self, locations, start_utc, end_utc):
        params = {
            "latitude": ",".join(f"{lat:.2f}" for lat, _ in locations),
            "longitude": ",".join(f"{lon:.2f}" for _, lon in locations),
            "hourly": ",".join(VARIABLES),
            "wind_speed_unit": "mph",
            "precipitation_unit": "inch",
            "timeformat": "unixtime",
            "timezone": "GMT",
            "start_hour": _hour(start_utc),
            "end_hour": _hour(end_utc),
        }
        url = f"{self.URL}?{urllib.parse.urlencode(params, safe=',:')}"
        self.requests += 1
        response = send(self._client, url, provider="Open-Meteo", deadline_s=self._deadline_s)
        try:
            body = response.json()
        except ValueError:
            body = None
        if response.status_code != 200:
            reason = str(body.get("reason", ""))[:200] if isinstance(body, dict) else ""
            log.warning("Open-Meteo HTTP %s: %s", response.status_code, reason)
            raise ProviderError("weather_unavailable",
                                f"The weather service rejected the request: {reason or response.status_code}.", 502)
        items = [body] if isinstance(body, dict) else body
        if not isinstance(items, list) or len(items) != len(locations):
            raise ProviderError("weather_unavailable", "The weather service returned an unexpected response.", 502)
        return [_parse(item) for item in items]


def _parse(item):
    units = item.get("hourly_units", {})
    for name, unit in EXPECTED_UNITS.items():
        if units.get(name) != unit:
            log.error("Open-Meteo unit for %s is %r, expected %r", name, units.get(name), unit)
            raise ProviderError("weather_unavailable", "The weather service returned unexpected units.", 502)
    hourly = item["hourly"]
    return HourlySeries(time=hourly["time"], **{v: hourly[v] for v in VARIABLES})


def cell_of(point):
    lat, lon = point
    return round(round(lat / CELL_DEG) * CELL_DEG, 2), round(round(lon / CELL_DEG) * CELL_DEG, 2)


class CachedWeather:
    """Keys the cache on our rounded cell and the hour window, never on the provider's snapped point."""

    def __init__(self, provider, cache, *, clock=time.monotonic):
        self._provider = provider
        self._cache = cache
        self._clock = clock

    @staticmethod
    def _key(cell, start_utc, end_utc):
        return f"wx:{cell[0]:.2f},{cell[1]:.2f}:{_hour(start_utc)}/{_hour(end_utc)}"

    def cached(self, points, start_utc, end_utc):
        """{point: HourlySeries} for the points whose cell is already cached; fetches nothing."""
        keys = {p: self._key(cell_of(p), start_utc, end_utc) for p in points}
        found = self._cache.get_many(list(set(keys.values())))
        return {p: found[k] for p, k in keys.items() if k in found}

    def for_points(self, points, start_utc, end_utc):
        """({point: HourlySeries}, stats)."""
        cells = sorted({cell_of(p) for p in points})
        keys = {c: self._key(c, start_utc, end_utc) for c in cells}
        cached = self._cache.get_many(list(keys.values()))
        found = {c: cached[k] for c, k in keys.items() if k in cached}
        missing = [c for c in cells if c not in found]
        started = self._clock()
        if missing:
            fetched = self._provider.hourly(missing, start_utc, end_utc)
            self._cache.set_many({keys[c]: s for c, s in zip(missing, fetched)}, CACHE_SECONDS)
            found.update(zip(missing, fetched))
        stats = {"locations": len(cells), "fetched": len(missing),
                 "fetchMs": round((self._clock() - started) * 1000)}
        log.info("weather: %d points, %d cells, %d fetched", len(points), len(cells), len(missing))
        return {p: found[cell_of(p)] for p in points}, stats
