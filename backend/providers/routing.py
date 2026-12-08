"""Truck routes. Interface plus the HERE Routing v8 implementation."""

import logging
import urllib.parse
from typing import Protocol

from domain.eta import Span
from domain.sampling import decode_polyline

from .errors import ProviderError
from .http import send
from .types import Notice, Route

log = logging.getLogger(__name__)

SPEED_CAP_MPS = 29.06  # 65 mph; HERE applies it to the ETA, not the route choice


class RoutingProvider(Protocol):
    def routes(self, origin, destination, *, gross_kg, departure_utc, alternatives, avoid_boxes=()):
        """[Route], fastest first as the provider orders them. `origin`/`destination` are (lat, lon);
        `departure_utc` is an aware datetime or None for "any"; boxes are (west, south, east, north)."""


class HereRouting:
    URL = "https://router.hereapi.com/v8/routes"

    def __init__(self, api_key, client, *, deadline_s=20.0):
        if not api_key:
            raise ProviderError("routing_not_configured", "The routing service is not configured on the server.", 503)
        self._key = api_key
        self._client = client
        self._deadline_s = deadline_s
        self.calls = 0

    def _url(self, origin, destination, gross_kg, departure_utc, alternatives, avoid_boxes):
        params = {
            "transportMode": "truck",
            "origin": f"{origin[0]:.6f},{origin[1]:.6f}",
            "destination": f"{destination[0]:.6f},{destination[1]:.6f}",
            "return": "polyline,summary",
            # Without segmentRef, HERE returns one span per section, which is useless for ETAs.
            "spans": "duration,length,segmentRef",
            "alternatives": alternatives,
            "vehicle[grossWeight]": int(gross_kg),
            "vehicle[speedCap]": SPEED_CAP_MPS,
            "departureTime": departure_utc.strftime("%Y-%m-%dT%H:%M:%SZ") if departure_utc else "any",
        }
        if avoid_boxes:
            params["avoid[areas]"] = "|".join("bbox:" + ",".join(f"{v:.5f}" for v in box) for box in avoid_boxes)
        params["apiKey"] = self._key
        # HERE rejects some of these characters when percent-encoded (E605001 for "=").
        return f"{self.URL}?{urllib.parse.urlencode(params, safe=',!:;=|')}"

    def routes(self, origin, destination, *, gross_kg, departure_utc, alternatives, avoid_boxes=()):
        url = self._url(origin, destination, gross_kg, departure_utc, alternatives, avoid_boxes)
        self.calls += 1
        response = send(self._client, url, provider="HERE", deadline_s=self._deadline_s)
        body = _json(response)
        if response.status_code in (401, 403):
            log.error("HERE refused the API key: HTTP %s", response.status_code)
            raise ProviderError("routing_unavailable", "The routing service refused our credentials.", 502)
        if response.status_code != 200:
            title = str(body.get("title") or "")[:200] if isinstance(body, dict) else ""
            log.warning("HERE HTTP %s: %s", response.status_code, title)
            raise ProviderError("routing_rejected", f"The routing service rejected the request: {title or response.status_code}.", 502)
        routes = [parse_route(r) for r in body.get("routes", [])]
        if not routes:
            codes = [n.get("code") for n in body.get("notices", [])]
            log.info("HERE returned no routes: %s", codes)
            raise ProviderError("no_route", "No truck route was found between these places. Check that both can be reached by road.", 422)
        return routes


def _json(response):
    try:
        return response.json()
    except ValueError:
        return {}


def parse_route(raw):
    points, spans, notices = [], [], []
    length = duration = 0
    for section in raw["sections"]:
        pts = decode_polyline(section["polyline"])
        if points and pts and points[-1] == pts[0]:
            pts = pts[1:]
        points.extend(pts)
        length += section["summary"]["length"]
        duration += section["summary"]["duration"]
        for s in section.get("spans", []):
            if "length" not in s or "duration" not in s:
                raise ProviderError("routing_rejected", "The routing service returned a route without timings.", 502)
            spans.append(Span(length_m=s["length"], duration_s=s["duration"]))
        for n in section.get("notices", []):
            notices.append(Notice(code=n.get("code", ""), severity=n.get("severity", "info"), title=n.get("title", "")))
    if not spans:
        raise ProviderError("routing_rejected", "The routing service returned a route without timings.", 502)
    return Route(id=raw.get("id", ""), points=points, length_m=length, duration_s=duration, spans=spans, notices=notices)
