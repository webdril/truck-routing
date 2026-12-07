"""Arrival times and matching hourly weather to them. Pure: no I/O, no clock reads.

Driving is assumed continuous: no fuel stops or hours-of-service breaks.
"""

import math
from bisect import bisect_right
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

HOUR_S = 3600
SLIDER_HOURS = 48
_OVERSHOOT_TOLERANCE_M = 1.0


@dataclass(frozen=True)
class Span:
    length_m: float
    duration_s: float  # from the speed-capped HERE request


def elapsed_seconds(spans, distance_m):
    """Seconds from departure to a distance along the route, interpolated within the span."""
    travelled = elapsed = 0.0
    for span in spans:
        if distance_m <= travelled + span.length_m:
            f = (distance_m - travelled) / span.length_m if span.length_m else 0.0
            return elapsed + max(f, 0.0) * span.duration_s
        travelled += span.length_m
        elapsed += span.duration_s
    if distance_m - travelled <= _OVERSHOOT_TOLERANCE_M:
        return elapsed
    raise ValueError(f"distance {distance_m:.0f} m is past the route end at {travelled:.0f} m")


def local_to_utc(naive_local, tz_name):
    """Departure entered in the origin's local time. Spring-forward gaps are rejected;
    autumn repeats take the first occurrence."""
    if naive_local.tzinfo is not None:
        raise ValueError("expected a local time without an offset")
    zone = ZoneInfo(tz_name)
    aware = naive_local.replace(tzinfo=zone, fold=0)
    utc = aware.astimezone(timezone.utc)
    if utc.astimezone(zone).replace(tzinfo=None) != naive_local:
        raise ValueError(f"{naive_local:%Y-%m-%d %H:%M} does not exist in {tz_name} (clocks go forward)")
    return utc


def to_local(utc_dt, tz_name):
    """Aware local time and its abbreviation, for display."""
    if utc_dt.tzinfo is None:
        raise ValueError("expected an aware UTC datetime")
    local = utc_dt.astimezone(ZoneInfo(tz_name))
    return local, local.tzname()


def precip_stamp(eta_unix):
    """Open-Meteo rain/showers/snowfall are totals for the preceding hour, so use the
    value stamped at the end of the hour being driven into (14:00 and 14:20 -> 15:00)."""
    return (math.floor(eta_unix / HOUR_S) + 1) * HOUR_S


@dataclass(frozen=True)
class WeatherAtEta:
    wind_mph: float | None
    gust_mph: float | None
    rain_in: float | None  # rain + showers
    snow_in: float | None


def _instant(eta_unix, times, values):
    i = bisect_right(times, eta_unix) - 1
    if i < 0:
        return None
    if times[i] == eta_unix:
        return values[i]
    if i + 1 >= len(times) or values[i] is None or values[i + 1] is None:
        return None
    f = (eta_unix - times[i]) / (times[i + 1] - times[i])
    return values[i] + (values[i + 1] - values[i]) * f


def _at_stamp(stamp, times, values):
    i = bisect_right(times, stamp) - 1
    return values[i] if i >= 0 and times[i] == stamp else None


def weather_at(eta_unix, series):
    """Weather for one ETA from an Open-Meteo hourly series (unixtime, GMT). Missing is None."""
    times = series["time"]
    stamp = precip_stamp(eta_unix)
    rain = _at_stamp(stamp, times, series["rain"])
    showers = _at_stamp(stamp, times, series["showers"])
    return WeatherAtEta(
        wind_mph=_instant(eta_unix, times, series["wind_speed_10m"]),
        gust_mph=_instant(eta_unix, times, series["wind_gusts_10m"]),
        rain_in=None if rain is None or showers is None else rain + showers,
        snow_in=_at_stamp(stamp, times, series["snowfall"]),
    )


def _floor_hour(dt):
    return dt.replace(minute=0, second=0, microsecond=0)


def _ceil_hour(dt):
    floor = _floor_hour(dt)
    return floor if floor == dt else floor + timedelta(hours=1)


def forecast_window(departure, last_arrival):
    """Open-Meteo start_hour and end_hour (UTC): from the departure hour through the later of
    the last arrival and the 48-hour slider, plus one hour for preceding-hour totals."""
    latest = max(last_arrival, departure + timedelta(hours=SLIDER_HOURS))
    return _floor_hour(departure), _ceil_hour(latest) + timedelta(hours=1)
