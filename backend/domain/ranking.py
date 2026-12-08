"""Route summaries, ranking and the recommendation reason. Pure: no I/O, no clock."""

import math
from dataclasses import dataclass, field

from .risk import Level


@dataclass(frozen=True)
class CheckpointRisk:
    level: Level | None
    miles: float  # represented miles


@dataclass(frozen=True)
class RouteInput:
    route_id: str
    name: str
    duration_s: float
    checkpoints: list = field(default_factory=list)


@dataclass(frozen=True)
class RouteSummary:
    route_id: str
    name: str
    duration_s: float
    miles_by_level: dict
    average_risk: float  # weighted by represented miles, 0 to 4

    @property
    def severe_miles(self):
        return self.miles_by_level[Level.SEVERE]

    @property
    def high_miles(self):
        return self.miles_by_level[Level.HIGH]

    @property
    def no_travel_miles(self):
        return self.miles_by_level[Level.NO_TRAVEL]

    @property
    def blocked(self):
        return self.no_travel_miles > 0


@dataclass(frozen=True)
class Ranking:
    ordered: list
    recommended: RouteSummary | None
    reason: str
    all_blocked: bool


def summarize(route):
    miles = {level: 0.0 for level in Level}
    for cp in route.checkpoints:
        if cp.level is None:
            raise ValueError(f"{route.name} has a checkpoint with unknown weather")
        miles[cp.level] += cp.miles
    total = sum(miles.values())
    average = sum(level * m for level, m in miles.items()) / total if total else 0.0
    return RouteSummary(route.route_id, route.name, route.duration_s, miles, average)


def _key(s):
    # Rounded so float noise does not decide.
    return (round(s.severe_miles, 1), round(s.high_miles, 1), round(s.average_risk, 2), s.duration_s)


def _blocked_key(s):
    return (round(s.no_travel_miles, 1), *_key(s))


def _num(miles):
    r = round(miles, 1)
    return f"{r:g}" if r == int(r) else f"{r:.1f}"


def display_minutes(seconds):
    """Whole minutes for display, rounding half up. Every time shown (durations, arrivals, ETAs)
    uses this, so departure plus the duration shown equals the arrival shown. Exact seconds are
    kept for weather matching."""
    return math.floor(seconds / 60 + 0.5)


def _duration_text(minutes):
    minutes = abs(minutes)
    hours, mins = divmod(minutes, 60)
    if not hours:
        return f"{mins} minutes" if mins != 1 else "1 minute"
    return f"{hours} h {mins} min" if mins else f"{hours} h"


def _minutes_apart(winner, other):
    """Difference between the two durations as shown, not the rounded exact difference."""
    return display_minutes(winner.duration_s) - display_minutes(other.duration_s)


def _time_note(winner, other):
    diff = _minutes_apart(winner, other)
    if diff == 0:
        return ""
    return f" Adds {_duration_text(diff)}." if diff > 0 else f" Saves {_duration_text(diff)}."


def _more_time(minutes):
    return f"{minutes} more minute{'s' if minutes != 1 else ''}" if minutes < 60 else f"{_duration_text(minutes)} more"


def _versus_fastest(winner, fastest):
    """Why a slower route won: the first criterion that separates it from the fastest route."""
    extra = _more_time(_minutes_apart(winner, fastest))
    letter = fastest.name.removeprefix("Route ")
    if fastest.blocked:
        nt = _num(fastest.no_travel_miles)
        return f"The fastest route ({letter}) has {nt} No Travel mile{'' if nt == '1' else 's'}. This route takes {extra}."
    w, f = _key(winner), _key(fastest)
    tag = f"the fastest route ({letter})"
    if w[0] != f[0]:
        return f"Fewer Severe miles than {tag}: {_num(w[0])} against {_num(f[0])}, for {extra}."
    if w[1] != f[1]:
        return f"Fewer High miles than {tag}: {_num(w[1])} against {_num(f[1])}, for {extra}."
    return f"Lower risk than {tag}: average {w[2]:.2f} against {f[2]:.2f}, for {extra}."


def _reason(winner, runner_up):
    if runner_up is None:
        return "The only route found."
    if runner_up.blocked:
        return f"{runner_up.name} has No Travel stretches.{_time_note(winner, runner_up)}"
    w, r = _key(winner), _key(runner_up)
    if w[0] != r[0]:
        return f"{_num(w[0])} Severe miles, against {_num(r[0])} on {runner_up.name}.{_time_note(winner, runner_up)}"
    if w[1] != r[1]:
        return f"{_num(w[1])} High miles, against {_num(r[1])} on {runner_up.name}.{_time_note(winner, runner_up)}"
    if w[2] != r[2]:
        return (f"Average risk {w[2]:.2f}, against {r[2]:.2f} on {runner_up.name}."
                f"{_time_note(winner, runner_up)}")
    if _minutes_apart(runner_up, winner) > 0:
        return f"Same risk as {runner_up.name}. {_duration_text(_minutes_apart(runner_up, winner))} faster."
    return f"Same risk and time as {runner_up.name}."


def rank(routes):
    """Unblocked routes by (severe, high, average risk, duration); a route with any No Travel
    checkpoint is blocked and never recommended while an unblocked route exists."""
    summaries = [summarize(r) for r in routes]
    if not summaries:
        raise ValueError("no routes to rank")
    open_ = sorted((s for s in summaries if not s.blocked), key=_key)
    blocked = sorted((s for s in summaries if s.blocked), key=_blocked_key)
    if not open_:
        return Ranking(blocked, None, "Do not depart at this time. Every route has No Travel stretches.", True)
    ordered = open_ + blocked
    winner = ordered[0]
    # A driver weighs the recommendation against the quickest option, so when the winner is
    # slower than the fastest route (as shown, to the minute), explain it against that route.
    fastest = min(summaries, key=lambda s: (display_minutes(s.duration_s), s.duration_s))
    if display_minutes(fastest.duration_s) < display_minutes(winner.duration_s):
        return Ranking(ordered, winner, _versus_fastest(winner, fastest), False)
    runner_up = ordered[1] if len(ordered) > 1 else None
    return Ranking(ordered, winner, _reason(winner, runner_up), False)
