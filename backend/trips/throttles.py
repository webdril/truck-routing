"""Per-IP limits. The client IP is the last X-Forwarded-For entry, which Caddy sets
(REST_FRAMEWORK NUM_PROXIES = 1); the app port is not published, so only Caddy reaches it."""

from rest_framework.throttling import AnonRateThrottle


class PlacesThrottle(AnonRateThrottle):
    scope = "places"


class AnalyzeBurstThrottle(AnonRateThrottle):
    scope = "analyze_burst"


class AnalyzeDailyThrottle(AnonRateThrottle):
    scope = "analyze_daily"


class HeatmapThrottle(AnonRateThrottle):
    scope = "heatmap"
