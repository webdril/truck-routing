"""Coordinates a trip analysis: routes, checkpoints, ETAs, weather, risk and ranking."""

import hashlib
import logging
import time
import uuid
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone

from django.conf import settings
from django.core.cache import cache
from tzfpy import get_tz

from domain.eta import elapsed_seconds, forecast_window, local_to_utc, to_local, weather_at
from domain.heatmap import band_grid, thin
from domain.ranking import CheckpointRisk, RouteInput, display_minutes, rank
from domain.risk import Level, classify, effective_thresholds
from domain.routes import MAX_ROUTES, Candidate, fallback_boxes, pick
from domain.sampling import M_PER_MILE, cumulative_m, haversine_m, place_checkpoints, simplify_indices
from providers.errors import ProviderError
from providers.geocoding import HereGeocoding
from providers.http import shared_client
from providers.routing import SPEED_CAP_MPS, HereRouting
from providers.types import Place
from providers.weather import CachedWeather, OpenMeteo

log = logging.getLogger(__name__)

LB_TO_KG = 0.45359237
TRACTOR_TRAILER_LB = 35_000  # assumed empty tractor and trailer; the load rules use cargo only
MAX_LOAD_LB = 80_000
PERMIT_NOTE_LB = 45_000
INTERVALS = (10, 25, 50)
PAST_SLACK = timedelta(minutes=15)
FORECAST_DAYS = 16  # Open-Meteo's series starts at 00:00 GMT today
SAME_PLACE_M = 1_000
ANALYSIS_SECONDS = 60 * 60
PLACES_SECONDS = 24 * 60 * 60
DRAW_TOLERANCE_DEG = 0.0002  # about 20 m; for drawing only

LEVEL_KEY = {Level.LOW: "low", Level.MODERATE: "moderate", Level.HIGH: "high",
             Level.SEVERE: "severe", Level.NO_TRAVEL: "noTravel"}
LEVEL_NAME = {Level.LOW: "Low", Level.MODERATE: "Moderate", Level.HIGH: "High",
              Level.SEVERE: "Severe", Level.NO_TRAVEL: "No Travel"}
ASSUMPTIONS = [
    "Driving is continuous: no fuel stops or hours-of-service breaks.",
    "Truck speed is capped at 65 mph for arrival times and ranking.",
    f"Routing uses cargo plus an assumed {TRACTOR_TRAILER_LB:,} lb tractor and trailer.",
    "Wind risk uses sustained wind; gusts are shown for information only.",
]


class InputError(Exception):
    def __init__(self, code, message, field=None, status=400):
        super().__init__(message)
        self.code, self.message, self.field, self.status = code, message, field, status


@dataclass(frozen=True)
class TripRequest:
    origin: Place
    destination: Place
    departure_local: datetime  # naive, in the origin's local time
    load_lb: float  # cargo only
    interval_miles: int


def gross_weight_kg(load_lb):
    return round((load_lb + TRACTOR_TRAILER_LB) * LB_TO_KG)


def zone_at(lat, lon):
    return get_tz(lon, lat) or None


def forecast_last_hour(now):
    return now.astimezone(timezone.utc).replace(hour=0, minute=0, second=0, microsecond=0) \
        + timedelta(days=FORECAST_DAYS) - timedelta(hours=1)


def _display_minute(dt_utc):
    """Nearest whole minute, rounding half up, for display only."""
    whole = dt_utc.replace(second=0, microsecond=0)
    return whole + timedelta(minutes=display_minutes((dt_utc - whole).total_seconds()))


def _time(dt_utc, zone):
    """`utc` keeps the exact second; `local` is rounded to the minute for display, the same way
    durations are, so departure plus the duration shown equals the arrival shown."""
    local, abbr = to_local(_display_minute(dt_utc), zone)
    return {"utc": dt_utc.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "local": local.isoformat(timespec="minutes"), "timeZone": zone, "abbreviation": abbr}


def _local_text(dt_utc, zone):
    local, abbr = to_local(_display_minute(dt_utc), zone)
    return f"{local:%a %b %-d, %H:%M} {abbr}"


# ---------------------------------------------------------------- places

def suggest_places(query, geocoder=None):
    key = "places:" + hashlib.sha256(" ".join(query.lower().split()).encode()).hexdigest()
    found = cache.get(key)
    if found is None:
        geocoder = geocoder or HereGeocoding(settings.HERE_API_KEY, shared_client())
        # The time zone lets the form show the origin's zone beside the departure field.
        found = [{"id": p.id, "label": p.label, "lat": p.lat, "lon": p.lon, "timeZone": zone_at(p.lat, p.lon)}
                 for p in geocoder.suggest(query)]
        cache.set(key, found, PLACES_SECONDS)
    return found


# ---------------------------------------------------------------- analysis

def _departure_utc(req, now):
    zone = zone_at(req.origin.lat, req.origin.lon)
    if not zone:
        raise InputError("unknown_time_zone", "Could not find the time zone at the origin.", "origin")
    try:
        departure = local_to_utc(req.departure_local, zone)
    except ValueError as exc:
        raise InputError("invalid_departure", str(exc), "departure") from exc
    if departure < now - PAST_SLACK:
        raise InputError("departure_in_past", "Departure is in the past. Choose a time from now on.", "departure")
    last = forecast_last_hour(now)
    if forecast_window(departure, departure)[1] > last:
        latest = last - timedelta(hours=49)
        raise InputError("departure_beyond_forecast",
                         f"Weather forecasts reach {FORECAST_DAYS} days ahead. Choose a departure no later than "
                         f"{_local_text(latest, zone)}.", "departure")
    return departure, zone


def _choose_routes(routing, req, departure, gross_kg):
    """Up to three usable routes: HERE alternatives first, then up to 4 avoid-area calls."""
    ends = ((req.origin.lat, req.origin.lon), (req.destination.lat, req.destination.lon))
    by_key = {}

    def candidates(routes, call):
        out = []
        for i, r in enumerate(routes):
            key = f"{call}.{i}"
            by_key[key] = r
            out.append(Candidate(key=key, points=r.points, duration_s=r.duration_s, critical=r.critical))
        return out

    first = routing.routes(*ends, gross_kg=gross_kg, departure_utc=departure, alternatives=6)
    kept, rejected = pick(candidates(first, 0))
    if not kept:
        reasons = "; ".join(sorted({why for _, why in rejected}))
        raise ProviderError("no_usable_route", f"No usable truck route was found ({reasons}).", 422)

    tried, fallback_failed = [], None
    for step in range(4):
        if len(kept) >= MAX_ROUTES:
            break
        boxes = fallback_boxes(kept)[step]
        if not boxes or boxes in tried:
            continue
        tried.append(boxes)
        try:
            extra = routing.routes(*ends, gross_kg=gross_kg, departure_utc=departure, alternatives=0, avoid_boxes=boxes)
        except ProviderError as exc:
            if exc.code == "no_route":
                continue
            # We already have real routes; show them rather than fail the whole analysis.
            log.warning("route fallback stopped: %s", exc.code)
            fallback_failed = exc.message
            break
        kept, more = pick(candidates(extra, step + 1), kept=kept)
        rejected += more
    for c, why in rejected:
        log.info("route %s rejected: %s", c.key, why)
    return [by_key[c.key] for c in kept], 1 + len(tried), fallback_failed


def _summary(level, cause, load_rule, w, load_lb):
    name = LEVEL_NAME[level]
    if level == Level.LOW:
        return name
    if cause == "wind":
        text = f"{name}: {w.wind_mph:.1f} mph wind"
        return text + (f" with a {load_lb:,.0f} lb load" if load_rule else "")
    if cause == "rain":
        return f"{name}: {w.rain_in:.2f} in/hr rain"
    return f"{name}: {w.snow_in:.2f} in/hr snow"


def _geometry(route):
    full = cumulative_m(route.points)
    scale = route.length_m / full[-1] / M_PER_MILE
    keep = simplify_indices(route.points, DRAW_TOLERANCE_DEG)
    return ([[round(route.points[i][1], 5), round(route.points[i][0], 5)] for i in keep],
            [round(full[i] * scale, 2) for i in keep])


def analyze(req, *, now, routing=None, weather=None):
    started = time.monotonic()
    departure, origin_zone = _departure_utc(req, now)
    gross_kg = gross_weight_kg(req.load_lb)
    open_meteo = None
    if routing is None:
        routing = HereRouting(settings.HERE_API_KEY, shared_client())
    if weather is None:
        open_meteo = OpenMeteo(shared_client())
        weather = CachedWeather(open_meteo, cache)

    routes, here_calls, fallback_failed = _choose_routes(routing, req, departure, gross_kg)

    # Checkpoints and ETAs along each route, from HERE's speed-capped span durations.
    plans = []
    for idx, route in enumerate(routes):
        checkpoints = place_checkpoints(route.points, route.length_m, req.interval_miles)
        etas = [departure + timedelta(seconds=elapsed_seconds(route.spans, cp.miles * M_PER_MILE))
                for cp in checkpoints]
        plans.append(("ABC"[idx], route, checkpoints, etas, departure + timedelta(seconds=route.duration_s)))

    last_arrival = max(p[4] for p in plans)
    start, end = forecast_window(departure, last_arrival)
    if end > forecast_last_hour(now):
        raise InputError("trip_beyond_forecast",
                         f"This trip arrives {_local_text(last_arrival, origin_zone)}, past the "
                         f"{FORECAST_DAYS}-day weather forecast. Choose an earlier departure.", "departure")

    points = [(cp.lat, cp.lon) for _, _, cps, _, _ in plans for cp in cps]
    series, weather_stats = weather.for_points(points, start, end)

    unknown, built = [], []
    for rid, route, checkpoints, etas, arrival in plans:
        rows = []
        for i, (cp, eta) in enumerate(zip(checkpoints, etas)):
            w = weather_at(eta.timestamp(), series[(cp.lat, cp.lon)])
            a = classify(w.wind_mph, w.rain_in, w.snow_in, req.load_lb)
            if a.level is None:
                unknown.append(f"Route {rid} mile {cp.miles:.0f}")
            rows.append((cp, eta, w, a))
        built.append((rid, route, rows, arrival))
    if unknown:
        raise ProviderError("weather_missing",
                            f"Weather is missing for {len(unknown)} checkpoints ({', '.join(unknown[:3])}). "
                            "Try again in a few minutes.", 502)

    ranking = rank([RouteInput(route_id=rid, name=f"Route {rid}", duration_s=route.duration_s,
                               checkpoints=[CheckpointRisk(a.level, cp.represented_miles) for cp, _, _, a in rows])
                    for rid, route, rows, _ in built])
    summaries = {s.route_id: s for s in ranking.ordered}
    order = [s.route_id for s in ranking.ordered]
    recommended = ranking.recommended.route_id if ranking.recommended else None

    out_routes = []
    for rid, route, rows, arrival in sorted(built, key=lambda b: order.index(b[0])):
        s = summaries[rid]
        geometry, vertex_miles = _geometry(route)
        checkpoints = []
        for i, (cp, eta, w, a) in enumerate(rows):
            zone = zone_at(cp.lat, cp.lon) or origin_zone
            checkpoints.append({
                "index": i,
                "lat": round(cp.lat, 5), "lon": round(cp.lon, 5),
                "miles": round(cp.miles, 2),
                "startMiles": round(max(0.0, cp.miles - (cp.miles - rows[i - 1][0].miles) / 2) if i else 0.0, 2),
                "endMiles": round(cp.miles + (rows[i + 1][0].miles - cp.miles) / 2 if i < len(rows) - 1 else cp.miles, 2),
                "representedMiles": round(cp.represented_miles, 2),
                "eta": _time(eta, zone),
                "weather": {"windMph": round(w.wind_mph, 1), "gustMph": None if w.gust_mph is None else round(w.gust_mph, 1),
                            "rainIn": round(w.rain_in, 3), "snowIn": round(w.snow_in, 3)},
                "level": LEVEL_KEY[a.level],
                "levelValue": int(a.level),
                "cause": a.cause,
                "loadRuleApplied": a.load_rule_applied,
                "summary": _summary(a.level, a.cause, a.load_rule_applied, w, req.load_lb),
            })
        worst = max(range(len(rows)), key=lambda i: (rows[i][3].level, -i))
        dest_zone = zone_at(req.destination.lat, req.destination.lon) or origin_zone
        out_routes.append({
            "id": rid,
            "name": f"Route {rid}",
            "rank": order.index(rid) + 1,
            "recommended": rid == recommended,
            "blocked": s.blocked,
            "distanceMiles": round(route.length_m / M_PER_MILE, 1),
            "durationSeconds": round(route.duration_s),
            "arrival": _time(arrival, dest_zone),
            "milesByLevel": {LEVEL_KEY[lvl]: round(m, 1) for lvl, m in s.miles_by_level.items()},
            "averageRisk": round(s.average_risk, 2),
            "worstCheckpoint": worst,
            "notices": [{"code": n.code, "severity": n.severity, "title": n.title} for n in route.notices],
            "geometry": geometry,
            "vertexMiles": vertex_miles,
            "checkpoints": checkpoints,
        })

    notes = []
    if len(routes) < MAX_ROUTES:
        notes.append(f"Only {len(routes)} distinct truck route{'s' if len(routes) != 1 else ''} found. "
                     "No other route was within 1.6 times the fastest time and different enough, "
                     "including detours around the route's midpoint.")
    if fallback_failed:
        notes.append(f"The search for more routes stopped early: {fallback_failed}")
    if req.load_lb > PERMIT_NOTE_LB:
        notes.append("Loads over 45,000 lb may need an overweight permit.")

    elapsed_ms = round((time.monotonic() - started) * 1000)
    stats = {"hereCalls": here_calls, "checkpoints": len(points),
             "weatherLocations": weather_stats["locations"], "weatherLocationsFetched": weather_stats["fetched"],
             "weatherRequests": open_meteo.requests if open_meteo else None, "elapsedMs": elapsed_ms}
    analysis_id = uuid.uuid4().hex
    result = {
        "analysisId": analysis_id,
        "expiresInSeconds": ANALYSIS_SECONDS,
        "origin": {"label": req.origin.label, "lat": req.origin.lat, "lon": req.origin.lon},
        "destination": {"label": req.destination.label, "lat": req.destination.lat, "lon": req.destination.lon},
        "departure": _time(departure, origin_zone),
        "loadLb": req.load_lb,
        "grossWeightKg": gross_kg,
        "speedCapMph": round(SPEED_CAP_MPS * 3600 / M_PER_MILE),
        "intervalMiles": req.interval_miles,
        "forecastWindow": {"startUtc": start.strftime("%Y-%m-%dT%H:%MZ"), "endUtc": end.strftime("%Y-%m-%dT%H:%MZ")},
        "thresholds": effective_thresholds(req.load_lb),
        "routes": out_routes,
        "recommendation": {"routeId": recommended, "reason": ranking.reason, "allBlocked": ranking.all_blocked},
        "notes": notes,
        "assumptions": ASSUMPTIONS,
        "stats": stats,
    }
    cache.set(f"analysis:{analysis_id}", result, ANALYSIS_SECONDS)
    log.info("analysis %s: routes=%d here_calls=%d checkpoints=%d weather_cells=%d fetched=%d ms=%d",
             analysis_id, len(routes), here_calls, len(points), weather_stats["locations"],
             weather_stats["fetched"], elapsed_ms)
    return result


# ---------------------------------------------------------------- heatmap

HEATMAP_HOURS = 48
HEATMAP_BAND_MILES = 40
HEATMAP_MAX_NEW_POINTS = 200
# Values are sent as integers: wind in hundredths of a mph, rain and snow in thousandths of an inch.
HEATMAP_SCALE = {"wind": 100, "rain": 1000, "snow": 1000}


def _utc(text, fmt):
    return datetime.strptime(text, fmt).replace(tzinfo=timezone.utc)


def _scaled(value, scale):
    return None if value is None else round(value * scale)


def heatmap(analysis_id, weather=None):
    """Weather on a grid around the routes for each hour from departure to +48 h. New grid points
    are capped at 200; checkpoint cells already cached by the analysis are added for free."""
    analysis = cache.get(f"analysis:{analysis_id}")
    if analysis is None:
        raise InputError("analysis_expired", "This analysis has expired. Run it again.", "analysisId", 410)
    found = cache.get(f"heatmap:{analysis_id}")
    if found is not None:
        return found

    started = time.monotonic()
    start = _utc(analysis["forecastWindow"]["startUtc"], "%Y-%m-%dT%H:%MZ")
    end = _utc(analysis["forecastWindow"]["endUtc"], "%Y-%m-%dT%H:%MZ")
    departure = _utc(analysis["departure"]["utc"], "%Y-%m-%dT%H:%M:%SZ")
    lines = [[(lat, lon) for lon, lat in r["geometry"]] for r in analysis["routes"]]
    grid, spacing = band_grid(lines, HEATMAP_BAND_MILES, HEATMAP_MAX_NEW_POINTS)

    weather = weather or CachedWeather(OpenMeteo(shared_client()), cache)
    on_route = weather.cached([(c["lat"], c["lon"]) for r in analysis["routes"] for c in r["checkpoints"]], start, end)
    extra = thin(list(on_route), grid, spacing / 2)
    series, stats = weather.for_points(grid, start, end)
    series.update({p: on_route[p] for p in extra})
    points = grid + extra

    fields = {"wind": [], "rain": [], "snow": []}
    missing = 0
    for hour in range(HEATMAP_HOURS + 1):
        at = (departure + timedelta(hours=hour)).timestamp()
        row = {k: [] for k in fields}
        for p in points:
            w = weather_at(at, series[p])
            missing += w.wind_mph is None or w.rain_in is None or w.snow_in is None
            row["wind"].append(_scaled(w.wind_mph, HEATMAP_SCALE["wind"]))
            row["rain"].append(_scaled(w.rain_in, HEATMAP_SCALE["rain"]))
            row["snow"].append(_scaled(w.snow_in, HEATMAP_SCALE["snow"]))
        for k in fields:
            fields[k].append(row[k])

    result = {
        "analysisId": analysis_id,
        "departure": analysis["departure"],
        "hours": HEATMAP_HOURS,
        "points": [[round(lon, 4), round(lat, 4)] for lat, lon in points],
        "spacingMiles": round(spacing, 1),
        "bandMiles": HEATMAP_BAND_MILES,
        "scale": HEATMAP_SCALE,
        **fields,
        "thresholds": analysis["thresholds"],
        "stats": {"gridPoints": len(grid), "routePoints": len(extra), "weatherLocationsFetched": stats["fetched"],
                  "missingValues": missing, "elapsedMs": round((time.monotonic() - started) * 1000)},
    }
    cache.set(f"heatmap:{analysis_id}", result, ANALYSIS_SECONDS)
    log.info("heatmap %s: grid=%d route=%d fetched=%d spacing=%.1f missing=%d", analysis_id, len(grid), len(extra),
             stats["fetched"], spacing, missing)
    return result


def same_place(a, b):
    return haversine_m((a.lat, a.lon), (b.lat, b.lon)) < SAME_PLACE_M
