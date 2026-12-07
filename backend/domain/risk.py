"""Checkpoint risk from weather and cargo load. Pure: no I/O, no clock."""

from dataclasses import dataclass
from enum import IntEnum


class Level(IntEnum):
    LOW = 0
    MODERATE = 1
    HIGH = 2
    SEVERE = 3
    NO_TRAVEL = 4


# Lower bounds, highest level first. A shared endpoint in the brief belongs to the
# higher level (the safer reading); rain and snow No Travel is strictly greater.
WIND_MPH = ((55, Level.NO_TRAVEL), (45, Level.SEVERE), (35, Level.HIGH), (25, Level.MODERATE))
RAIN_IN = ((0.50, Level.SEVERE), (0.25, Level.HIGH), (0.10, Level.MODERATE))
RAIN_NO_TRAVEL_ABOVE = 1.00
SNOW_IN = ((2.0, Level.SEVERE), (1.0, Level.HIGH), (0.5, Level.MODERATE))
SNOW_NO_TRAVEL_ABOVE = 3.0

# Load rules apply to cargo weight only, and only to wind.
NO_TRAVEL_LOAD_LB = 30_000  # wind 45 to < 55
SEVERE_LOAD_LB = 40_000  # wind 35 to < 45


@dataclass(frozen=True)
class Assessment:
    level: Level | None  # None means Unknown: weather was missing
    cause: str  # "wind", "rain", "snow" or "missing"
    load_rule_applied: bool
    wind_level: Level | None = None
    rain_level: Level | None = None
    snow_level: Level | None = None


def _banded(value, bands, no_travel_above=None):
    if no_travel_above is not None and value > no_travel_above:
        return Level.NO_TRAVEL
    for lower, level in bands:
        if value >= lower:
            return level
    return Level.LOW


def wind_level(mph, load_lb):
    """Wind level after the load rules, and whether a load rule raised it."""
    base = _banded(mph, WIND_MPH)
    if base == Level.SEVERE and load_lb > NO_TRAVEL_LOAD_LB:
        return Level.NO_TRAVEL, True
    if base == Level.HIGH and load_lb > SEVERE_LOAD_LB:
        return Level.SEVERE, True
    return base, False


def classify(wind_mph, rain_in, snow_in, load_lb):
    """Highest of wind (after load rules), rain and snow. Values are unrounded."""
    if wind_mph is None or rain_in is None or snow_in is None:
        return Assessment(level=None, cause="missing", load_rule_applied=False)
    wind, raised = wind_level(wind_mph, load_lb)
    rain = _banded(rain_in, RAIN_IN, RAIN_NO_TRAVEL_ABOVE)
    snow = _banded(snow_in, SNOW_IN, SNOW_NO_TRAVEL_ABOVE)
    # max() keeps the first of equal levels, so ties report wind, then rain, then snow.
    level, cause = max(((wind, "wind"), (rain, "rain"), (snow, "snow")), key=lambda p: p[0])
    return Assessment(level=level, cause=cause, load_rule_applied=raised and cause == "wind",
                      wind_level=wind, rain_level=rain, snow_level=snow)


def effective_thresholds(load_lb):
    """Lower bounds per level for this load, for the client's heatmap colouring."""
    wind = {"moderate": 25, "high": 35, "severe": 45, "no_travel": 55}
    if load_lb > NO_TRAVEL_LOAD_LB:
        wind["no_travel"] = 45
    if load_lb > SEVERE_LOAD_LB:
        wind["severe"] = 35
    return {
        "wind": wind,
        "rain": {"moderate": 0.10, "high": 0.25, "severe": 0.50, "no_travel_above": RAIN_NO_TRAVEL_ABOVE},
        "snow": {"moderate": 0.5, "high": 1.0, "severe": 2.0, "no_travel_above": SNOW_NO_TRAVEL_ABOVE},
    }
