# Weather-Aware Truck Routing

Helps a truck driver choose the safest of up to three routes, given the weather forecast along each route, the cargo weight and the travel time.

**Live:** https://emeka-truck-routing.southafricanorth.cloudapp.azure.com

![Denver to Casper with a 42,000 lb load: three routes coloured by risk at the truck's arrival, the weather map at departure, and the recommendation](docs/screenshot.png)

Enter an origin, destination, departure time (in the origin's local time), cargo weight and checkpoint spacing, or click one of the example trips. The app:

1. asks HERE for truck routes and keeps up to three distinct ones;
2. places checkpoints every 10, 25 or 50 miles and works out when the truck reaches each one;
3. fetches the hourly Open-Meteo forecast for each checkpoint and rates it from Low to No Travel, using the wind, rain, snow and load rules below;
4. ranks the routes and explains the recommendation;
5. then loads a weather map of the corridor for the 48 hours after departure, with a slider.

## Contents

- [Run it locally](#run-it-locally)
- [Architecture](#architecture)
- [Risk rules](#risk-rules)
- [Ranking](#ranking)
- [Assumptions](#assumptions)
- [Known limits](#known-limits)
- [Tests](#tests)
- [What would come next](#what-would-come-next)
- [How AI tools were used](#how-ai-tools-were-used)

## Run it locally

You need a HERE API key (free from the [HERE platform](https://platform.here.com/)) with Routing and Autosuggest enabled. Open-Meteo needs no key.

### With Docker (closest to production)

Needs Docker with Compose, and ports 80 and 443 free.

```bash
git clone https://github.com/webdril/truck-routing.git
cd truck-routing
cp .env.example .env
python3 -c 'import secrets; print(secrets.token_urlsafe(50))'   # paste into SECRET_KEY
```

Set these in `.env`:

```
HERE_API_KEY=<your key>
SECRET_KEY=<the generated value>
ALLOWED_HOSTS=localhost
DEBUG=0
SITE_ADDRESS=http://localhost
```

```bash
docker compose up --build
```

Open http://localhost. `curl http://localhost/api/health` should report `"hereConfigured": true`.

### With the development servers

Needs Python 3.12 and Node 24. Uses the same `.env` as above.

```bash
python3 -m venv .venv
.venv/bin/pip install -r backend/requirements.txt -r backend/requirements-dev.txt

# Terminal 1: the API on port 8000 (no database or migrations needed).
# The frontend's dev proxy calls it as 127.0.0.1, so allow that host too.
cd backend
set -a; . ../.env; set +a
DEBUG=1 ALLOWED_HOSTS=localhost,127.0.0.1 ../.venv/bin/python manage.py runserver

# Terminal 2: the frontend on port 5173, which forwards /api to port 8000
cd frontend
npm ci
npm run dev
```

Open http://localhost:5173.

Deploying to the Azure VM is described in [docs/deploy.md](docs/deploy.md).

## Architecture

```
Browser: React, TypeScript, Material UI, MapLibre GL
   │  /api/places   /api/trips/analyze   /api/trips/heatmap
   ▼
Caddy (HTTPS) ──► gunicorn, 1 worker, 8 threads ──► Django + Django REST Framework
                                                     ├─ trips/      views, serializers, services (coordinates a request)
                                                     ├─ providers/  HERE Routing v8, HERE Autosuggest, Open-Meteo
                                                     └─ domain/     pure Python: risk, checkpoints, ETAs, route choice, ranking, heatmap grid
```

- **`backend/domain/`** has no Django, network or clock: risk levels, checkpoint placement, arrival times and weather matching, route selection, ranking and the heatmap grid. Most tests are here.
- **`backend/providers/`** wraps each provider behind a small interface and converts responses to our own dataclasses. Requests retry with backoff on 429 and server errors, within a time limit.
- **`backend/trips/services.py`** runs an analysis: routes → checkpoints and ETAs → weather → risk → ranking. The result is cached for an hour under an ID, so the heatmap request can reuse it.
- **Caching:** Django's in-process cache, which is why gunicorn runs a single worker. Weather is cached per 0.05° cell (about 3 miles) for 30 minutes, so overlapping routes and the heatmap share fetches. Address suggestions are cached for a day.
- **Frontend look:** one Material UI theme in `frontend/src/theme.ts`: deep navy, one green accent kept for the recommendation, neutral greys, and shared type sizes, corners and shadows. The risk colours in `levels.ts` stay separate. The Inter font ships with the app, so no font is fetched from a third party. Transitions are short and switched off when the system asks for reduced motion.
- **API errors** always have the shape `{code, message, field?}`. Requests are rate-limited per client IP: suggestions 120 a minute, analyses 10 a minute and 150 a day, heatmaps 30 a minute.
- **Frontend:**
  - The map is created once, and routes and checkpoints are GeoJSON sources updated in place.
  - Every route's checkpoints are on the map. The selected route's are drawn on top; the other routes' are smaller and fainter, and clicking one selects that route and opens its popup. At 10-mile spacing the other routes' checkpoints appear once the map is zoomed in far enough for them to be at least 8 px apart; at 25 and 50 miles they always show.
  - The weather map is a small canvas in Web Mercator, drawn below the routes. The server's weather points form a regular latitude/longitude grid. Each pixel is interpolated bilinearly from the four corners of its grid cell, so the field is smooth, equals the forecast at every grid point, and never exceeds the values around it, so peaks are kept. The weights are worked out once per trip, and the band fades out evenly with distance from the routes.
  - Moving the slider only redraws that canvas on the next animation frame. It makes no network requests and re-renders no React components except the slider itself.
  - Route labels are placed in screen space so they don't cover routes, each other or the slider.

### API

| Endpoint | Purpose |
|---|---|
| `GET /api/health` | Status, version, and whether the HERE key is set |
| `GET /api/places?q=` | Address suggestions in the US, with each place's time zone |
| `POST /api/trips/analyze` | Routes, checkpoints, risk, ranking and the recommendation |
| `POST /api/trips/heatmap` | `{analysisId}` → hourly wind, rain and snow on a grid around the routes, for hours 0 to 48 |

## Risk rules

Each checkpoint gets the **highest** of its wind, rain and snow levels. Values are classified unrounded.

| Condition | Low | Moderate | High | Severe | No Travel |
|---|---|---|---|---|---|
| Wind, mph | < 25 | 25 to < 35 | 35 to < 45 | 45 to < 55 | ≥ 55 |
| Rain, in/hr | < 0.10 | 0.10 to < 0.25 | 0.25 to < 0.50 | 0.50 to 1.00 | > 1.00 |
| Snow, in/hr | < 0.5 | 0.5 to < 1.0 | 1.0 to < 2.0 | 2.0 to 3.0 | > 3.0 |

Load rules apply to wind only and use the cargo weight:

- Wind 45 to < 55 mph with more than 30,000 lb: **No Travel**.
- Wind 35 to < 45 mph with more than 40,000 lb: **Severe**.
- Exactly 30,000 or 40,000 lb does not trigger them.

The cards and popups say why a checkpoint has its level, for example "Severe: 36.1 mph wind with a 42,000 lb load".

**Matching weather to the truck:** arrival times are interpolated from HERE's per-segment durations, not from an average speed. Wind is a point-in-time value, so it is interpolated between the two surrounding hours. Rain, showers and snowfall are totals for the *preceding* hour, so an arrival at 14:20 (or at exactly 14:00) uses the value stamped 15:00. If any checkpoint has no forecast value, the analysis fails with a message rather than guessing.

## Ranking

1. A route with any No Travel checkpoint is **blocked**. It is never recommended while an unblocked route exists.
2. Unblocked routes are ranked by fewest Severe miles, then fewest High miles, then lowest average risk, then shortest time. Miles are rounded to 0.1 and average risk to 0.01, so rounding noise doesn't decide. Average risk is weighted by the miles each checkpoint represents, on a scale of 0 (all Low) to 4 (all No Travel).
3. If every route is blocked, nothing is recommended. The app says "Do not depart at this time" and lists routes by fewest No Travel miles.
4. The reason is always checkable against the numbers on the route cards:
   - When the recommended route is slower than the fastest route, it is compared with the fastest one, on the first criterion that separates them. For example: "Lower risk than the fastest route (A): average 0.27 against 0.36, for 19 more minutes." If the fastest route is blocked, the reason says how many No Travel miles it has.
   - When the recommended route is the fastest, it is compared with the runner-up. For example: "Average risk 0.00, against 0.18 on Route B. Saves 7 minutes."
   - Minutes come from the durations as displayed, so the extra time always matches the cards.

Each checkpoint represents the road from halfway back to the previous checkpoint to halfway forward to the next, so the represented miles add up to the route's length.

**Choosing the three routes:**
- HERE is asked for the fastest route plus up to 6 alternatives. The app keeps the fastest and the alternatives that differ most from it.
- A route is dropped if it shares more than 85% of its length with one already kept, takes more than 1.6 times the fastest time, goes out and back along the same road, or has a critical restriction notice.
- Short trips often get only two routes. The app then asks again up to 4 times, avoiding a 12-mile and then a 20-mile box around the middle of the routes found so far.
- If there are still fewer than three, it shows what it found and says why. It never duplicates a route.

## Assumptions

- **Shared thresholds go to the higher level.** The brief puts 0.25 in/hr of rain in both Moderate and High; we use High, the safer reading. Exactly 1.00 in/hr of rain and 3.0 in/hr of snow stay Severe, because No Travel is strictly greater.
- **Wind means sustained wind** (`wind_speed_10m`). Gusts are shown for information only.
- **No Travel blocks a route**, as described under Ranking; the brief does not say where it ranks.
- **Driving is continuous:** no fuel stops or hours-of-service breaks. On long trips the real arrival times would be later.
- **Vehicle weight:** HERE gets the gross weight, cargo plus an assumed 35,000 lb for the tractor and trailer. The load rules use cargo only.
- **Truck speed is capped at 65 mph** (`vehicle[speedCap]`) for arrival times and ranking.
- **The weather map's hour 0 is the departure time,** not now. It shows the weather everywhere at the chosen hour, while routes and checkpoints show the weather when the truck arrives, so the two can correctly disagree.
- **Times are rounded to the nearest minute for display**, so departure plus the time shown equals the arrival shown. Weather matching uses exact times.
- **Departure is entered in the origin's local time zone,** never the browser's. The server finds the zone from the origin's coordinates.

## Known limits

- **Weather quota:** Open-Meteo's free tier is for non-commercial use, with about 10,000 location requests a day. A cross-country analysis at 10-mile checkpoints needs several hundred locations, so heavy use can hit the limit. The app then shows an error and never invents weather.
- **Analyses expire after an hour,** or when the server restarts, because the cache lives in the single gunicorn process. Adding workers needs a shared cache such as Redis first.
- **Forecast range:** Open-Meteo forecasts 16 days ahead, and the trip plus the 48-hour weather map must fit inside it.
- **US only:** address suggestions are limited to the United States.
- **The weather map is approximate:** it interpolates between grid points that are 8 to about 45 miles apart (wider on long trips) and rounds values slightly. Checkpoint ratings use exact forecast values.
- **Route labels** are placed using an estimate of their drawn size; very crowded views can still be tight.
- **Browser tests** run in the Playwright Docker image and are not part of CI yet.

## Tests

| Suite | Command | What it covers |
|---|---|---|
| Backend (pytest, 179 tests) | `cd backend && ../.venv/bin/python -m pytest` | Every required risk case and boundary, checkpoints and represented miles, ETAs across midnight, time zones and a DST change, weather hour matching, route selection, ranking, providers (from saved responses, no network), the API, error messages, rate limits, and keeping the HERE key out of logs |
| Frontend unit (20) | `cd frontend && npm test` | The browser's risk code against the same shared cases (`shared/risk_cases.json`); the weather map: exact at grid points, continuous, no overshoot, peaks kept, softened level edges, even band edge, Web Mercator alignment; label placement; when other routes' checkpoints show |
| Type check | `cd frontend && npm run typecheck` | |
| Browser (Playwright) | see below | Every screen and failure message at 1440×900, 1366×650 and 390×844; overlaps on the map; arrival arithmetic; slider by mouse, touch and keyboard; no requests while dragging |

The browser tests use saved real API responses, so they use no provider quota. On Linux:

```bash
cd frontend
npm ci
npm run build:e2e
docker run --rm --network host --user "$(id -u):$(id -g)" -e HOME=/tmp -v "$PWD":/work -w /work \
  mcr.microsoft.com/playwright:v1.65.2-noble npx playwright test
```

Measured in those tests on Chicago to Los Angeles: drawing one weather-map frame takes a median of about 2 ms and at most about 6 ms. The target was under 8 ms.

CI (`.github/workflows/ci.yml`) runs the backend tests, Django's deployment checks, the frontend unit tests, the type check and the Docker build.

## What would come next

- A shared cache (Redis), so the API can run more than one worker and analyses survive restarts.
- Browser tests in CI.
- Separate wind, rain and snow layers and a play button for the weather map (cut for time, as the brief allows).
- Hours-of-service breaks and fuel stops in arrival times.
- Comparing several departure times, to answer "when should I leave?" as well as "which way?".
- Selecting a checkpoint or a stretch of the risk strip and highlighting the same spot on the map.

## How AI tools were used

The code in this repository was written with Claude Code, Anthropic's coding agent, working from a written specification: [CLAUDE.md](CLAUDE.md). The specification sets out the brief's rules, the decisions made along the way and the milestones. Claude Code wrote the code, tests and documentation milestone by milestone, ran the tests, and checked the interface in a real browser with Playwright.

I used Claude to turn the brief into a written spec, and Claude Code to build it one milestone at a time. I checked the results of each milestone before starting the next.

**Decisions.** The brief left some cases open. I went with these, and can explain each one:
- A route with any No Travel stretch is never recommended while a safer one exists.
- Truck speed is capped at 65 mph, because HERE's first result averaged 68 mph, which looked too fast for a loaded truck and would have matched checkpoints to the wrong hour of weather.
- Rain or snow exactly on a shared threshold counts as the higher risk level.

**Testing.** I deployed the app to my own Azure VM and tested it there on my laptop, and opened it on my phone over mobile data. I ran real trips, changed dates, and used the forecast slider. That led to changes: I couldn't tell the example trips were clickable, so they were redesigned and moved to the top. Testing on my laptop also showed that the results were hidden below the form, and that one arrival time was a minute off.

**Review.** I read the risk, ranking and arrival-time code (`risk.py`, `ranking.py` and `eta.py`) and checked it against the brief. AI also helped me review the finished code against the brief, which found a broken test command and missing checkpoints on the unselected routes. Both were fixed.
