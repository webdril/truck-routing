"""Our own shapes for provider data. Provider responses are converted to these at the boundary."""

from dataclasses import dataclass, field

from domain.eta import Span


@dataclass(frozen=True)
class Place:
    id: str
    label: str
    lat: float
    lon: float


@dataclass(frozen=True)
class Notice:
    code: str
    severity: str  # "critical" or "info"
    title: str


@dataclass(frozen=True)
class Route:
    id: str
    points: list = field(repr=False)  # [(lat, lon)] along the whole route
    length_m: float
    duration_s: float  # from the speed-capped request
    spans: list = field(repr=False)  # [Span], in order along the route
    notices: list = field(default_factory=list)  # [Notice]

    @property
    def critical(self):
        return any(n.severity == "critical" for n in self.notices)


@dataclass(frozen=True)
class HourlySeries:
    """Open-Meteo hourly values for one location; None where the provider had no value."""

    time: list  # unix seconds, GMT, hourly
    wind_speed_10m: list  # mph, instant
    wind_gusts_10m: list  # mph, instant
    rain: list  # inches, preceding-hour total
    showers: list  # inches, preceding-hour total
    snowfall: list  # inches of new snow, preceding-hour total

    def __getitem__(self, name):  # domain.eta.weather_at reads series["time"] etc.
        return getattr(self, name)


__all__ = ["Place", "Notice", "Route", "HourlySeries", "Span"]
