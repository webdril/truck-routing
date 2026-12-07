"""Address suggestions. Interface plus the HERE Autosuggest implementation."""

import logging
import urllib.parse
from typing import Protocol

from .errors import ProviderError
from .http import send
from .types import Place

log = logging.getLogger(__name__)

US_CENTER = "39.83,-98.58"  # Autosuggest needs `at`; the country filter does the real narrowing


class GeocodingProvider(Protocol):
    def suggest(self, query):
        """[Place] for a partial address."""


class HereGeocoding:
    URL = "https://autosuggest.search.hereapi.com/v1/autosuggest"

    def __init__(self, api_key, client, *, deadline_s=6.0):
        if not api_key:
            raise ProviderError("geocoding_not_configured", "Address search is not configured on the server.", 503)
        self._key = api_key
        self._client = client
        self._deadline_s = deadline_s

    def suggest(self, query):
        params = {"q": query, "at": US_CENTER, "in": "countryCode:USA", "limit": 6, "lang": "en-US", "apiKey": self._key}
        url = f"{self.URL}?{urllib.parse.urlencode(params, safe=',:')}"
        response = send(self._client, url, provider="HERE", deadline_s=self._deadline_s)
        if response.status_code != 200:
            log.warning("HERE Autosuggest HTTP %s", response.status_code)
            raise ProviderError("geocoding_unavailable", "Address search failed. Try again shortly.", 502)
        places = []
        for item in response.json().get("items", []):
            pos = item.get("position")
            if not pos:  # category and chain queries have no single place
                continue
            label = (item.get("address") or {}).get("label") or item.get("title", "")
            places.append(Place(id=item.get("id", label), label=label, lat=pos["lat"], lon=pos["lng"]))
        return places
