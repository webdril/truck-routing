# Weather-Aware Truck Routing

React + Django app that helps a truck driver choose the safest of three routes, given weather, load weight and travel time. This is a take-home assessment for Spotter: 4 days, 16 working hours at most. The brief says to prioritize correctness and clarity over extra features, so build what is here and nothing more.

Scoring: 40% routes, weather, risk and recommendation logic. 40% UI, map and heatmap smoothness. 15% code quality. 5% docs and walkthrough.

## How to work in this repo

- Work one milestone at a time (see the end). Stop after each one, show the checks passing, and wait for review.
- Write the tests for `risk`, `sampling`, `eta` and `ranking` before the code. These modules are pure Python: no Django imports, no network, no clock reads.
- Items marked **[VERIFY]** are unconfirmed. Check them against current official docs or a live call before relying on them, and say what you found.
- If a rule here conflicts with the brief, the brief wins. Say so instead of quietly choosing.
- Never invent weather or routes when a provider fails. Show the error.
- Keep comments for reasons, not narration. Small commits, one concern each.
- API keys stay on the server, in environment variables. Commit `.env.example`, never `.env`.

## Stack

| Part | Choice | Reason |
|---|---|---|
| Frontend | React, TypeScript, Vite, Material UI, TanStack Query | The job posting asks for Material UI |
| Map | MapLibre GL JS | WebGL, no token needed for the library |
| Base map | OpenFreeMap `https://tiles.openfreemap.org/styles/positron` (verified: no key, 200 OK) | Muted style, so risk colors stand out |
| Backend | Django, Django REST Framework, httpx; gunicorn, one worker with 8 threads | Required by the brief and posting |
| Cache | Django's local-memory cache, in dev and production. It works only because there is one gunicorn worker; **do not add workers without moving to Redis** | Weather and route reuse |
| Routing, geocoding | HERE Routing v8 (`transportMode=truck`), HERE Geocoding/Autosuggest | Truck routing, weight input, alternatives |
| Weather | Open-Meteo forecast API | Hourly, many coordinates per request |

Do not use openrouteservice's public API for routes: it limits alternative routes to trips of 100 km.

No user accounts and no saved trips. Add a database model only if something needs one.

## Inputs

- **Origin and destination:** autocomplete, storing coordinates and label. Debounce by 250 ms and cancel stale requests.
- **Departure:** date and time **in the origin's local time zone**, with the zone shown beside the field. The user's browser may be in another country, so never use the browser's zone. The client sends a local time with no offset; the server resolves the zone from the origin's coordinates and converts to UTC.
- **Load weight:** cargo weight in pounds, above 0 and up to 80,000. Over 45,000, show a note that the trip may need an overweight permit.
- **Checkpoint interval:** 10, 25 or 50 miles. Default 25.

Reject a past departure (allow 15 minutes of slack), matching origin and destination, and trips where any arrival or the 48-hour slider window runs past the available forecast. Open-Meteo forecasts cover at most 16 days.

## Domain rules

### 1. Weather thresholds

Levels are ordered: Low 0, Moderate 1, High 2, Severe 3, No Travel 4.

| Condition | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind, mph | < 25 | 25 to < 35 | 35 to < 45 | 45 to < 55 | >= 55 |
| Rain, in/hr | < 0.10 | 0.10 to < 0.25 | 0.25 to < 0.50 | 0.50 to 1.00 | > 1.00 |
| Snow, in/hr | < 0.5 | 0.5 to < 1.0 | 1.0 to < 2.0 | 2.0 to 3.0 | > 3.0 |

The brief's rain and snow ranges share endpoints (0.25 is in both Moderate and High). We put a shared endpoint in the **higher** level, the safer reading. Exactly 1.00 rain and exactly 3.0 snow remain Severe, because the brief says No Travel is strictly greater. Wind is continuous, so 34.6 mph is Moderate. Classify unrounded values.

### 2. Load rules (wind only)

- Wind >= 55: No Travel for any load.
- Wind 45 to < 55 and load **> 30,000 lb**: No Travel.
- Wind 35 to < 45 and load **> 40,000 lb**: Severe.

Exactly 30,000 and exactly 40,000 lb do not trigger the rules.

Checkpoint risk is the **highest** of wind (after load rules), rain and snow. Return which condition caused it and whether a load rule raised it, so the UI can say "Severe: 38 mph wind with a 42,000 lb load".

### 3. Wind means sustained wind

Classify on `wind_speed_10m`. Show `wind_gusts_10m` as information only. The brief says "wind" without mentioning gusts. Record this choice in the README.

### 4. Checkpoints and the miles they represent

Place checkpoints at 0, d, 2d, and so on, plus the destination. Each checkpoint represents the road from halfway back to its previous neighbor to halfway forward to the next one. These lengths must add up to the route distance.

Example: 60 miles at a 25-mile interval gives checkpoints at 0, 25, 50 and 60, representing 12.5, 25, 17.5 and 5 miles.

Measure distance along the route line and scale it to the provider's reported distance.

### 5. Arrival times

Interpolate each ETA from the provider's cumulative duration along the route, not from one average speed. Request `spans=duration,length,segmentRef` from HERE. Durations are in seconds, lengths in meters, and each span's `offset` indexes the section polyline. `segmentRef` is needed: with only `duration,length`, HERE returns one span for the whole section. Use the durations from the speed-capped request (see Decisions). Interpolate between span boundaries.

Display each ETA in the checkpoint's local zone with its abbreviation. Store and compute in UTC. Driving is assumed continuous: no fuel stops or hours-of-service breaks. State this in the UI and README, because it affects ETAs on long trips.

### 6. Matching weather to an ETA

Open-Meteo's hourly fields use different time bases:

- `wind_speed_10m` is an instant value. Interpolate linearly between the two surrounding hours.
- `rain`, `showers` and `snowfall` are totals for the **preceding** hour. For an ETA of 14:20, use the value stamped **15:00**, which covers 14:00 to 15:00. At exactly 14:00, also use 15:00, the hour being driven into.

Rain rate is `rain + showers`. Request `wind_speed_unit=mph`, `precipitation_unit=inch`, `timeformat=unixtime`, `timezone=GMT`, and assert the returned `hourly_units` before using values. Verified 2026-12-07: they come back as `mp/h` (not `mph`) for wind and `inch` for rain, showers and snowfall. Snowfall is new snow depth, not its water equivalent.

Missing weather is **Unknown**, never Low. If any checkpoint is Unknown after retries, fail the analysis with a clear message and a retry button.

### 7. Three routes

1. Ask HERE for `alternatives=6`, the maximum; it counts routes **in addition to** the best one. Keep the fastest route plus the 2 alternatives most different from it, measured by shared length along the route lines. Drop any alternative that takes over 1.6 times the fastest time.
2. Drop near-duplicates: routes sharing more than 85% of their length with one already kept.
3. If fewer than three usable routes remain, call the fallback, with **at most 4 extra HERE calls** and `alternatives=0`. Each call sends `avoid[areas]=bbox:west,south,east,north`, with several boxes separated by `|`. Try, in order, stopping once three routes are kept:
   1. a box reaching 12 mi each side of the fastest route's midpoint (measured along the line);
   2. the same, plus a 12 mi box on the midpoint of each kept alternative;
   3. and 4. the same two calls with 20 mi boxes.

   Every route, normal or fallback, is usable only if it:
   - shares no more than 85% of its length with each route already kept;
   - takes no more than 1.6 times the fastest time;
   - does not go out and back along the same road: no more than 2% of its length revisits a cell it left more than 2 km earlier;
   - has no `critical` notices.
4. If there are still fewer than three, show what exists and say why. Never duplicate a route to reach three.

Send HERE the **gross** weight in kilograms as `vehicle[grossWeight]` (integer kg): cargo plus an assumed 35,000 lb for tractor and trailer. The load rules use cargo weight only. Surface any critical restriction notice HERE returns (`notices[].severity` is `critical` or `info`; a `critical` notice means the section must not be used without further evaluation).

### 8. Recommendation

The brief's order: fewest Severe miles, fewest High miles, lowest average risk, shortest travel time. It does not say where No Travel fits. A naive sort on Severe miles could recommend a route containing No Travel stretches, so:

- A route with any No Travel checkpoint is **blocked** and cannot be recommended while an unblocked route exists.
- Rank unblocked routes by `(severe_miles, high_miles, average_risk, duration)`, ascending. Round miles to 0.1 and average risk to 0.01 so noise does not decide.
- Average risk is weighted by represented miles, on the 0 to 4 scale.
- If **all** routes are blocked, recommend none. Say "Do not depart at this time" and list routes by fewest No Travel miles, then the normal order.

Return a short reason built from the first criterion that separated the winner from the runner-up, such as "0 Severe miles, against 75 on Route B. Adds 42 minutes."

### Required test cases

| Wind | Rain | Snow | Load | Expected |
|---|---|---|---|---|
| 24.9 | 0 | 0 | 45,000 | Low |
| 25 | 0 | 0 | 10,000 | Moderate |
| 35 | 0 | 0 | 40,000 | High |
| 35 | 0 | 0 | 40,001 | Severe |
| 45 | 0 | 0 | 30,000 | Severe |
| 45 | 0 | 0 | 30,001 | No Travel |
| 55 | 0 | 0 | 1 | No Travel |
| 0 | 0.25 | 0 | 10,000 | High |
| 0 | 1.00 | 0 | 10,000 | Severe |
| 0 | 1.01 | 0 | 10,000 | No Travel |
| 0 | 0 | 3.0 | 10,000 | Severe |
| 0 | 0 | 3.1 | 10,000 | No Travel |
| 30 | 0.6 | 0 | 10,000 | Severe, caused by rain |

Also test: represented miles sum to the route distance; a trip shorter than the interval; an ETA crossing midnight, a time zone and a daylight saving change; 14:00 and 14:20 hour matching; ranking where each criterion in turn decides; one blocked route; all routes blocked.

## Weather requests: stay inside the limits

Open-Meteo's free tier allows under 600 calls a minute, 5,000 an hour and 10,000 a day, for non-commercial use. Batching many coordinates into one request saves round trips, but plan as though **each location counts as a call**. Its terms also warn that hosts such as Vercel, Netlify and Render may be limited earlier than expected.

- Round coordinates to 0.05 degrees (about 3 miles) and fetch each cell once. Overlapping routes then share data.
- Cache each cell's hourly series for 30 minutes.
- Fetch in batches of about 100 locations, with at most 3 requests at once.
- Cap the heatmap at 200 extra points.
- On a 429, back off and retry within a fixed time limit, then show a plain error.
- Log location counts per analysis. A cross-country trip at 10 miles can need more than 800 points before deduplication, so test that case.
- Show the Open-Meteo attribution.

## Deployment

- Host: an Azure Ubuntu 24.04 VM (x86_64, 8 GB) at `emeka-truck-routing.southafricanorth.cloudapp.azure.com`, using Docker Compose. Steps are in `docs/deploy.md`.
- One multi-stage `Dockerfile`: Vite builds React, then Django serves the API and the build (WhiteNoise) under gunicorn.
- Compose project `truck-routing` has two services, `app` and `caddy`. Only Caddy publishes ports (80 and 443) and handles automatic HTTPS. Both restart unless stopped. Caddy's `/data` volume holds certificates and must persist.
- Configuration comes from `.env`: `HERE_API_KEY`, `SECRET_KEY`, `ALLOWED_HOSTS`, `DEBUG` (0 in production), `SITE_ADDRESS` and `APP_VERSION`. Django trusts `X-Forwarded-Proto` from Caddy. Caddy does the HTTP to HTTPS redirect, not Django.
- The container health check calls `/api/health` with the first `ALLOWED_HOSTS` entry as the Host header, so `localhost` is never added to `ALLOWED_HOSTS`.
- The VM also runs another project's container, `ai-copilot-postgres-1`. Never stop, remove or reconfigure it. Never run `docker system prune` or prune volumes. Only touch the `truck-routing` Compose project.
- CI (`.github/workflows/ci.yml`) runs the backend tests and Django deploy checks, the frontend type check and the Docker build.

## API

- `GET /api/health` returns `{status, version, hereConfigured}`. The page shows it.
- `GET /api/places?q=` returns address suggestions.
- `POST /api/trips/analyze` takes inputs and returns routes (geometry, distance, duration, checkpoints, miles by level, average risk, blocked flag, rank), the recommendation and its reason, and the effective thresholds for this load.
- `POST /api/trips/heatmap` takes the analysis ID and returns the corridor grid for hours 0 to 48 in one response.

Split the calls so routes appear without waiting for the heatmap. Keep the analysis in cache under its ID, and return a clear "expired, run again" error when it has gone. Use one error shape throughout: `{code, message, field?}`.

Backend layout:

```
backend/
  domain/      risk.py sampling.py eta.py ranking.py
  providers/   routing.py geocoding.py weather.py   (interfaces plus HERE and Open-Meteo)
  trips/       serializers.py views.py services.py
```

`services.py` coordinates. Views stay thin. Provider responses become our own dataclasses at the boundary.

## Heatmap: the part most likely to go wrong

**Do not use MapLibre's `heatmap` layer.** It draws point density, so a cluster of calm points looks dangerous. We need an interpolated field of values.

1. **Server:** build a grid covering a band about 40 miles either side of the routes, widening the spacing on long trips to stay under the point cap. Return points plus compact arrays `[hour][point]` for wind, rain and snow, hours 0 to 48.
2. **Client, once per trip:** set up a canvas of about 256 to 384 pixels on its long side, in **Web Mercator** space so it lines up with the map. For each pixel inside the band, precompute its 4 nearest points and inverse-distance weights in typed arrays. Fade the band's edges.
3. **Client, per frame:** blend the two surrounding hours, apply the weights, convert values to a risk score using the thresholds the server sent, look up a color, and write the pixels.
4. Attach the canvas as a MapLibre canvas source below the route lines and labels.

Slider rules:

- Hour 0 is **departure**, not now. Show the hour offset and the actual local time at the origin.
- **No network calls while dragging.** The whole 48 hours is already in the browser.
- Keep the live slider value in a ref and draw with `requestAnimationFrame`. Dragging must not re-render the route list or the map component.
- Target under 8 ms per frame on a laptop. Measure in the browser profiler. If it exceeds that, reduce canvas size first, then consider a worker.
- Include play and pause, keyboard control, and layer choices: Risk, Wind, Rain, Snow.

The heatmap shows weather at the chosen hour **everywhere at once**. Checkpoints show weather at the **truck's arrival**. Label this difference in the UI, because the two can correctly disagree.

Risk logic must not drift between Python and TypeScript. Keep one JSON fixture of the test cases above and run both test suites against it.

## Interface

Desktop: a left panel about 400 px wide with the form, then results, and the map filling the rest. The slider sits along the map's bottom edge. On phones, the map is on top with a scrollable sheet below.

- **Route cards:** recommended one first, with its reason. Each shows travel time, distance, arrival time, miles at High, Severe and No Travel, worst checkpoint, and a thin strip of risk along the route.
- **Map:** all three routes visible. The selected one is colored by segment risk and drawn on top; the others are muted but clickable. Checkpoints open a popup with ETA, wind, gust, rain, snow, level and cause.
- **Linked selection:** choosing a card, strip segment or checkpoint highlights the same thing elsewhere.
- **Risk colors** need a text label or icon too. Check them for color-blind readers and against the base map.
- Design the loading, empty, error, fewer-than-three-routes and all-blocked states.
- Prefill nothing hidden. Offer two or three example trips as buttons so a reviewer can start in one click.

Render checkpoints as a GeoJSON layer, not as DOM markers. Update sources with `setData`; never rebuild the map.

## Milestone 0 findings (2026-12-07)

Sources: live Open-Meteo and OpenFreeMap calls; the HERE Routing v8 OpenAPI spec (version 8.166.1) from `https://router.hereapi.com/v8/openapi`, which needs no key. The HERE docs site returns 403 to automated fetches. Live HERE results come from `python3 -I spikes/here_spike.py`, run on 2026-12-07 with `departureTime=any`.

HERE (from the spec):
- `alternatives` is 0 to 6 and counts routes *aside from* the optimal one. Request 6, then dedupe down to 3.
- `spans` accepts `length` (meters) and `duration` (seconds), plus `baseDuration` and `typicalDuration`. A span's `offset` is a coordinate index into the section's Flexible Polyline. The spike checks that the spans add up to the section summary.
- Weight: `vehicle[grossWeight]` and `vehicle[currentWeight]`, both integer kg; each defaults to the other. Send `grossWeight`. (`truck[...]` is the legacy namespace.)
- Speed cap: `vehicle[speedCap]` in m/s, 1 to 70, valid for truck. It adjusts the ETA only, not the route choice, and it "cannot decrease" the ETA. `vehicle[speedCapPerFc]` caps speed by road class. **Live:** the cap works. Dallas to Denver at 45,000 lb went from 12.17 h to 13.19 h with a 65 mph cap and to 14.01 h at 60 mph. The fastest span over one minute dropped from 76.3 mph to 65.9 mph, so span durations include the cap. On Chicago to Indianapolis it changed nothing, because HERE's truck speeds there are already under 65.
- Gross weight (live, Dallas to Denver, 7 routes): it raises travel time on every route. The fastest route took 11.74 h with no weight, 12.00 h with 0 lb of cargo, 12.17 h at 45,000 lb and 12.63 h at 80,000 lb. Geometry was unchanged for routes 1 to 6. The 7th alternative changed (952.6 to 1,030.0 mi) as soon as any weight was sent. Always send it.
- Pass-through via syntax: `via=lat,lng!passThrough=true`. Do not percent-encode `!`, `=`, `:` or `|` in HERE query values; HERE returns E605001 if `=` arrives as `%3D`.
- Use `departureTime=any` in tests and the spike, so live traffic does not make comparisons noisy. Use the real departure in the app.

Open-Meteo (live):
- One GET with 100 comma-separated locations: HTTP 200 in about 2 s, about 1.4 MB for 16 days, a JSON **array** with one object per location in input order, and no nulls. The URL was about 1.4 KB.
- Returned coordinates snap to the model grid, for example 41.88/-87.63 becomes 41.8795/-87.6497. Key the cache on our rounded request cell, not on the returned value.
- `forecast_days` must be 0 to 16; 17 gets a 400. The series starts at **00:00 GMT today**, not now, so 16 days is 384 hours. `end_hour` is accepted only up to about today + 15 days.
- Errors are HTTP 400 with `{"error": true, "reason": "..."}`.

Fixtures (no keys) are in `backend/tests/fixtures/`: `open_meteo_batch_3pts_48h.json`, `open_meteo_error_400.json`, `here_truck_chi_indy_alt6.json` (2 routes), `here_truck_chi_indy_avoid_mid.json` (the fallback's third route) and `here_truck_dal_hou_alt6.json` (3 routes). The HERE fixtures were requested with a 45,000 lb load, the 65 mph cap and `segmentRef` spans. They are trimmed to route id, section summary, polyline, notices and span offset, length and duration. Regenerate them with `python3 -I spikes/make_fixtures.py`.

HERE route counts and overlap (live, no weight). Overlap is the share of one route's length within about 55 m of another's line:
- Chicago to Indianapolis (185 mi): **only 2 routes, even with `alternatives=6`** (185.4 and 216.5 mi). They overlap 30% / 25%. **This fails the 3-route check.** Fallback test (45,000 lb, 65 mph cap):
  - **A, avoid areas:** a 6 mi box on the fastest route's midpoint gave 211.9 mi, 1.18× the fastest time and 83% overlap, which only just passes. A 12 mi box gave 198.5 mi, 1.16× and 70% overlap: usable, with one call.
  - **B, pass-through vias** offset 10%, 20% and 30% of the straight-line distance to each side: 5 of 6 usable (57% to 80% overlap, 1.18× to 1.47×). The +30% via overlapped 95% and went partly out and back. Usable results depend on choosing the side.
  - **Chosen: A with a 12 mi box.** It works in one call, needs no choice of side, and showed no out-and-back. Rule 7 step 3 is updated.
  - Confirmation: Dallas to Houston and Atlanta to Charlotte, both under 250 mi, already return 3 usable routes. A 12 mi box still gives a usable distinct route on each (56% and 70% overlap; a 6 mi box on Atlanta to Charlotte gave 86%, a reject). LA to Las Vegas (about 270 mi) returns only 2 usable routes; A adds a usable third (13% overlap, 1.37×).
- Dallas to Denver (799 mi): 3 routes with `alternatives=2`, 7 with 6. Overlap with the fastest route ranges from 0.6% to 54%. Picking the fastest plus the 2 least-overlapping gives routes 1, 7 and 2 (or 5), all well under 1.6 times the fastest time.
- Chicago to Los Angeles (2,017 mi): 3 routes with either setting (2,016.8, 2,125.4 and 2,101.4 mi). Overlap is 7% to 45%. One `tollTransponder` notice came back, with severity `info`.
- Span totals: length and duration match the section summary exactly (+0 m, +0 s) in every case. Without `segmentRef`, though, every section was a single span. With it, Chicago to Indianapolis has 272 spans, none longer than 4.0 mi, and Dallas to Denver has 1,789.

### Decisions (Mekoos, 2026-12-07)

- Speed cap `vehicle[speedCap]=29.06` (65 mph). Use the capped durations for ETAs and ranking. List it as an assumption in the README.
- Route selection as in rule 7, step 1: request 6 alternatives, keep the fastest plus the 2 most different, and drop any over 1.6 times the fastest time.
- Open-Meteo: request only the hours needed, with `start_hour` and `end_hour` (GMT, `YYYY-MM-DDTHH:MM`). Cover from the departure hour through the later of the last arrival and departure + 48 h, **plus one hour** so preceding-hour rain and snow totals can be matched.

### Status

Milestone 0 is **closed** (2026-12-07). Every [VERIFY] item is answered. Short trips that return 2 routes get a third from the avoid-area fallback. If that fails, show the routes found with the "fewer than three" message (rule 7, step 4).

## Milestone 3 findings (2026-12-08)

- HERE Autosuggest returns 400 without `at`, `in=bbox`, `in=circle` or `in=ring`; `in=countryCode:USA` alone is not enough. We send `at` at the centre of the US with `in=countryCode:USA` and drop items without a `position` (category and chain queries).
- Time zones come from coordinates offline with `tzfpy` (no network, 4.8 MB). `tzdata` is pinned so `zoneinfo` works in the slim image.
- Live runs (42,000 lb, 08:00 next day): Chicago to Indianapolis needed one avoid-area call for its third route; Dallas to Denver and Chicago to Los Angeles got three from the first call. Chicago to Los Angeles at 10 miles is 629 checkpoints and 583 weather cells, fetched in about 4.5 s.

## Milestone 4 decisions (2026-12-08)

- `/api/places` results include `timeZone` (from `tzfpy`), so the form shows the origin's zone beside the departure field without another endpoint.
- Example trip buttons fill the form with tomorrow 08:00 at the origin and run the analysis at once (one click for a reviewer).
- Risk colours: Low blue, Moderate amber, High orange, Severe red, No Travel near-black purple. Lightness falls as risk rises, so the order holds for red-green colour blindness; every colour also has a text label.
- The map is created once; route lines, risk segments and checkpoints are GeoJSON sources updated with `setData`. Checkpoints are drawn for the selected route only. An invisible `heatmap-slot` layer marks where milestone 5's canvas layer goes: above the base map, below route lines and labels.
- Browser tests (`frontend/e2e`, Playwright) answer every API call from saved real analyze responses and use no provider quota. Run them in `mcr.microsoft.com/playwright:v1.65.2-noble` with `--network host` (WSL lacks Chromium's system libraries). Only the `e2e` build mode exposes the map to tests; the production bundle does not contain it.
- `spikes/corridor_weather.py` scans about 65 corridor points for 4 days in one Open-Meteo request to find real risky trips for demos.

## Milestone 5 decisions (2026-12-08)

- `POST /api/trips/heatmap {analysisId}`: a grid over the band 40 miles either side of the routes, at the finest spacing (from 8 miles) that keeps new grid points at or under 200, plus checkpoint cells already cached by the analysis (thinned to half the spacing, never fetched again). Hours 0 to 48 from departure, matched the same way as checkpoints. Values are integers: wind in hundredths of a mph, rain and snow in thousandths of an inch. The result is cached with the analysis; an expired analysis answers 410 `analysis_expired`.
- The heatmap shows combined risk for the trip's load only; the Wind/Rain/Snow layer choices and playback were cut, as the brief allows.
- Within each level the colour moves from pale to the legend colour (Low also gets more opaque), so a calm trip still shows a moving field; opacity rises with the level so Severe reads red over the pale base map.
- The browser's risk code (`frontend/src/heat/risk.ts`) uses the effective thresholds the server sends. `shared/risk_thresholds.json` holds them for every load in `risk_cases.json`; the Python suite checks that file against `effective_thresholds`, and `npm test` runs the TypeScript cases against both files.
- Other routes are coloured by risk too, thinner and fainter. Each route has a map label (letter, time, "Recommended"), placed away from other routes and other labels.
- Drawing cost on Chicago to Los Angeles (Playwright, software WebGL): median 0.9 ms per frame, worst 4.3 to 5.2 ms over 240 frames; dragging makes no network requests.

## Laptop review fixes (2026-12-08)

- Displayed times round half up to the minute everywhere (`domain.ranking.display_minutes`): durations, arrivals, checkpoint ETAs and the minutes in the recommendation reason (the difference between the two durations as shown). `utc` values keep exact seconds and weather matching uses exact times. Before this, local times were truncated, so 08:00 + 9 h 5 min could show 17:04.
- After an analysis the form folds into a one-line trip summary with "Edit trip" beside the title; it reopens with the same values, and reopens by itself when the server reports a field error. Example buttons still fill the form and run.
- Route cards show Moderate, High, Severe and No Travel miles (to 0.1, as ranked) and average risk on the 0 to 4 scale, so the reason can be checked on the cards. Only the selected card adds the worst checkpoint and notices. Three cards fit at 1366 x 650 and 1366 x 768.
- Route labels are placed in screen space by `frontend/src/labels.ts`: on screen, above the legend and slider, clear of each other and of every route line. MapLibre's own collision handling hid labels instead of moving them. The browser tests check all three sizes (1440 x 900, 1366 x 650, 390 x 844) for overlay, route and label overlap.

## Milestone 6 decisions (2026-12-08)

- Recommendation reason: when the recommended route is slower (to the displayed minute) than the fastest route, it is compared with the fastest on the first separating criterion ("Lower risk than the fastest route (A): average 0.27 against 0.54, for 16 more minutes."), or the fastest route's No Travel miles are named if it is blocked. Otherwise it is compared with the runner-up as before. The ranking itself is unchanged.
- Heatmap: `POST /api/trips/heatmap` returns only the regular lat/lon lattice (with its origin and steps). The browser interpolates each pixel bilinearly from its cell's four corners (exact at grid points, no overshoot) and fades the band by distance from the routes. This replaced inverse-distance weighting, which drew round blobs and a scalloped edge.
- Every log line passes through `config.log_filters.RedactSecrets`, which removes the HERE key and any `apiKey=` value, including from tracebacks; Django's own loggers are routed through it.
- Example trips are a row of buttons above the form on the first screen; they fill the form with tomorrow 08:00 at the origin and run.

## Milestones (about 16 hours)

| # | Work | Hours | Done when |
|---|---|---|---|
| 0 | Provider spike: HERE truck alternatives on 3 real trips (about 200, 800 and 2,000 miles), Open-Meteo batch call | 1 | Every [VERIFY] item is answered |
| 1 | Skeleton of both apps, CI, **deployed** | 1.5 | The hosted page calls the hosted API |
| 2 | Pure domain modules with tests | 2 | All required cases pass |
| 3 | Providers, caching, analyze endpoint | 3 | A real trip returns ranked routes |
| 4 | Form, route cards, map, checkpoints | 3.5 | The main flow works on desktop and phone |
| 5 | Heatmap and slider | 3 | Smooth drag, profiled, no requests while dragging |
| 6 | Error states, polish, cross-country test | 1 | Each failure has a sensible screen |
| 7 | README, then Loom | 1 | A stranger can run it from the README |

If time runs short, cut the Wind/Rain/Snow layer choices and playback. Do not cut tests, error states or slider smoothness.

## README must include

Live link, setup, a short architecture description, the risk and ranking rules, the assumptions above (shared endpoints, sustained wind, No Travel handling, continuous driving, vehicle weight, 65 mph truck speed cap used for ETAs and ranking, slider starting at departure), known limits, what would come next, and how AI tools were used.
