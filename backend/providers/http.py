"""Shared HTTP client and retry with backoff. URLs carry the HERE key, so they are never logged."""

import logging
import random
import time

import httpx

from .errors import ProviderError

log = logging.getLogger(__name__)

RETRY_STATUSES = {429, 500, 502, 503, 504}
MAX_WAIT_S = 8.0

_client = None
# Module-level so tests can swap in a fake clock.
_sleep = time.sleep
_clock = time.monotonic


def shared_client():
    global _client
    if _client is None:
        _client = httpx.Client(
            timeout=httpx.Timeout(20.0, connect=5.0),
            limits=httpx.Limits(max_connections=10, max_keepalive_connections=10),
            headers={"User-Agent": "truck-routing/1.0"},
        )
    return _client


def _retry_after(response):
    try:
        return max(0.0, float(response.headers.get("Retry-After", "")))
    except ValueError:
        return None


def send(client, url, *, provider, deadline_s, sleep=None):
    """GET with retries on 429, 5xx and network errors until `deadline_s` runs out.
    Returns the last response for other statuses; the caller interprets them."""
    sleep = sleep or _sleep
    give_up_at = _clock() + deadline_s
    attempt = 0
    while True:
        attempt += 1
        try:
            response = client.get(url)
        except httpx.HTTPError as exc:
            response, failure = None, type(exc).__name__
        else:
            if response.status_code not in RETRY_STATUSES:
                return response
            failure = f"HTTP {response.status_code}"
        wait = (_retry_after(response) if response is not None else None)
        if wait is None:
            wait = min(MAX_WAIT_S, 2 ** (attempt - 1)) * (0.75 + random.random() / 2)
        if _clock() + wait > give_up_at:
            log.warning("%s failed after %d attempts: %s", provider, attempt, failure)
            if response is not None and response.status_code == 429:
                raise ProviderError(f"{provider.lower().replace('-', '_')}_rate_limited",
                                    f"{provider} is limiting our requests right now. Try again in a minute.", 503)
            raise ProviderError(f"{provider.lower().replace('-', '_')}_unavailable",
                                f"{provider} did not respond. Try again shortly.", 502)
        log.info("%s %s, retrying in %.1f s (attempt %d)", provider, failure, wait, attempt)
        sleep(wait)
