import fs from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

// Saved real responses from the analyze endpoint (weather fetched on 2026-12-07/08).
const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const DENVER_CASPER = "analysis-denver-casper.json"; // Route C has 25 Severe miles; B is recommended
const CHICAGO_LA = "analysis-chicago-la.json"; // calm, 2,000 miles
// Heatmap responses saved with the analyses above, keyed by analysis ID.
const HEATMAPS = Object.fromEntries(
  ["heatmap-denver-casper.json", "heatmap-chicago-la.json"].map((n) => {
    const h = fixture(n);
    return [h.analysisId, h];
  }),
);
const HEATMAP_DOWN = { code: "open_meteo_rate_limited", message: "Open-Meteo is limiting our requests right now. Try again in a minute." };
const SEATTLE_WENATCHEE = "analysis-seattle-wenatchee.json"; // HERE found only 2 routes
const SHOTS = process.env.SHOTS ?? "test-results/screenshots";

const PLACES = [
  { id: "p-chi", label: "Chicago, IL, United States", lat: 41.88425, lon: -87.63245, timeZone: "America/Chicago" },
  { id: "p-chh", label: "Chicago Heights, IL, United States", lat: 41.50615, lon: -87.63560, timeZone: "America/Chicago" },
];

type Console = { errors: string[] };

async function setup(page: Page): Promise<Console> {
  const seen: Console = { errors: [] };
  // The browser logs every failed response itself; tests that return errors on purpose expect those.
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && seen.errors.push(m.text()));
  page.on("pageerror", (e) => seen.errors.push(e.message));
  await page.route("**/api/places**", (r) => r.fulfill({ json: { results: PLACES } }));
  // Analyses saved without a heatmap get the provider error, which also shows the heatmap's error state.
  await page.route("**/api/trips/heatmap", (r) => {
    const h = HEATMAPS[r.request().postDataJSON().analysisId];
    return h ? r.fulfill({ json: h }) : r.fulfill({ status: 503, json: HEATMAP_DOWN });
  });
  return seen;
}

/** Test data only: every checkpoint turned into No Travel, to show the all-blocked screen. */
function allBlocked() {
  const a = fixture(DENVER_CASPER);
  for (const r of a.routes) {
    for (const cp of r.checkpoints) {
      Object.assign(cp, { level: "noTravel", levelValue: 4, cause: "wind", summary: `No Travel: ${(cp.weather.windMph = 57.5).toFixed(1)} mph wind` });
    }
    r.milesByLevel = { low: 0, moderate: 0, high: 0, severe: 0, noTravel: r.distanceMiles };
    Object.assign(r, { blocked: true, recommended: false, averageRisk: 4 });
  }
  a.recommendation = { routeId: null, reason: "Do not depart at this time. Every route has No Travel stretches.", allBlocked: true };
  return a;
}

async function shot(page: Page, info: TestInfo, name: string) {
  await page.screenshot({ path: `${SHOTS}/${info.project.name}-${name}.png` });
}

async function mapSettled(page: Page) {
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: { loaded(): boolean; isMoving(): boolean; areTilesLoaded(): boolean } }).__map;
    return !!m && m.loaded() && !m.isMoving() && m.areTilesLoaded();
  }, null, { timeout: 20_000 });
}

/** Screen position of a [lon, lat] on the map. */
async function onMap(page: Page, lonLat: [number, number]) {
  const p = await page.evaluate((ll) => {
    const m = (window as unknown as { __map: { project(ll: [number, number]): { x: number; y: number } } }).__map;
    return m.project(ll);
  }, lonLat);
  const box = (await page.getByTestId("map").boundingBox())!;
  return { x: box.x + p.x, y: box.y + p.y };
}

type Line = { geometry: [number, number][] };

/** A visible point on `route`, as far as possible from every other route and not under a label. */
async function pointOnlyOn(page: Page, route: Line, others: Line[]) {
  const box = (await page.getByTestId("map").boundingBox())!;
  const overlayTop = (await page.getByLabel("Risk legend").boundingBox())!.y; // legend and slider below this
  const candidates: { x: number; y: number; gap: number }[] = [];
  for (const ll of route.geometry.filter((_, i) => i % 5 === 0)) {
    const p = await onMap(page, ll);
    // Stay clear of the edges, the zoom buttons, the legend and the slider.
    if (p.x < box.x + 40 || p.x > box.x + box.width - 60 || p.y < box.y + 60 || p.y > overlayTop - 20) continue;
    let gap = Infinity;
    for (const o of others) for (const q of o.geometry) gap = Math.min(gap, Math.hypot(q[0] - ll[0], q[1] - ll[1]));
    candidates.push({ ...p, gap });
  }
  candidates.sort((a, b) => b.gap - a.gap);
  for (const c of candidates) {
    const underLabel = await page.evaluate(([x, y, left, top]) => {
      const m = (window as unknown as { __map: { queryRenderedFeatures(b: number[][], o: object): unknown[] } }).__map;
      const px = x - left, py = y - top;
      return m.queryRenderedFeatures([[px - 8, py - 8], [px + 8, py + 8]], { layers: ["route-labels"] }).length > 0;
    }, [c.x, c.y, box.x, box.y]);
    if (!underLabel) return c;
  }
  throw new Error("no clear point on the route");
}

async function runExample(page: Page, body: unknown, status = 200) {
  const requests: Record<string, unknown>[] = [];
  await page.route("**/api/trips/analyze", async (r) => {
    requests.push(r.request().postDataJSON());
    await r.fulfill({ status, json: body });
  });
  await page.getByRole("button", { name: /Salt Lake City → Denver/ }).first().click();
  return requests;
}

test("empty state offers examples and shows no internal labels", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Weather-Aware Truck Routing" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Chicago → Indianapolis/ })).toBeVisible();
  await expect(page.getByText(/HERE key|version/i)).toHaveCount(0);
  await mapSettled(page);
  await shot(page, info, "1-empty");
  expect(seen.errors).toEqual([]);
});

test("form shows field errors and the origin's time zone", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Analyze routes" }).click();
  await expect(page.getByText("Choose an origin from the suggestions.")).toBeVisible();
  await expect(page.getByText("Enter the cargo weight in pounds.")).toBeVisible();

  await page.getByLabel("Origin").fill("Chic");
  await page.getByRole("option", { name: "Chicago, IL, United States" }).click();
  await expect(page.getByText(/^C[SD]T$/)).toBeVisible();
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await page.getByLabel("Departure").fill(`${tomorrow}T09:30`);
  await expect(page.getByText("Local time at the origin (America/Chicago)")).toBeVisible();

  await page.getByLabel("Cargo weight").fill("50000");
  await expect(page.getByText(/may need an overweight permit/)).toBeVisible();
  await shot(page, info, "2-field-errors");
  expect(seen.errors).toEqual([]);
});

test("loading state", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  let release = () => {};
  await page.route("**/api/trips/analyze", async (r) => {
    await new Promise<void>((done) => (release = done));
    await r.fulfill({ json: fixture(DENVER_CASPER) });
  });
  await page.getByRole("button", { name: /Salt Lake City → Denver/ }).click();
  await expect(page.getByText("Finding truck routes and checking the weather…")).toBeVisible();
  await expect(page.getByRole("button", { name: "Analyzing…" })).toBeDisabled();
  await mapSettled(page);
  await shot(page, info, "3-loading");
  release();
  await expect(page.getByText("Recommended: Route B")).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test("results, route selection on the map and checkpoint popup", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  const requests = await runExample(page, fixture(DENVER_CASPER));
  await expect(page.getByText("Recommended: Route B")).toBeVisible();

  // The example sends tomorrow 08:00 at the origin, with no offset.
  const sent = requests[0] as { departure: string; loadLb: number; intervalMiles: number };
  expect(sent.departure).toMatch(/^\d{4}-\d\d-\d\dT08:00$/);
  expect(new Date(sent.departure + ":00Z").getTime()).toBeGreaterThan(Date.now());
  expect([sent.loadLb, sent.intervalMiles]).toEqual([42000, 25]);

  const cards = page.getByRole("list", { name: "Routes" }).getByRole("listitem");
  await expect(cards).toHaveCount(3);
  await expect(cards.first()).toContainText("Recommended");
  await expect(cards.nth(2)).toContainText("Severe: 36.1 mph wind with a 42,000 lb load");
  await mapSettled(page);
  await shot(page, info, "4-results");

  // Clicking a muted route on the map selects it.
  const a = fixture(DENVER_CASPER);
  const routeC = a.routes.find((r: { id: string }) => r.id === "C");
  const p = await pointOnlyOn(page, routeC, a.routes.filter((r: { id: string }) => r.id !== "C"));
  await page.mouse.click(p.x, p.y);
  await expect(page.getByRole("button", { name: /Route C\. Show on map/ })).toHaveAttribute("aria-pressed", "true");

  // Open the worst checkpoint on Route C.
  await mapSettled(page);
  const worst = routeC.checkpoints[routeC.worstCheckpoint];
  const q = await onMap(page, [worst.lon, worst.lat]);
  await page.mouse.click(q.x, q.y);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText(`Route C · mile ${Math.round(worst.miles)}`);
  await expect(popup).toContainText("Severe");
  await expect(popup).toContainText("Gust");
  await expect(popup).toContainText(/Arrives \w{3} \w{3} \d+, \d\d:\d\d M[SD]T/);
  await shot(page, info, "5-popup");
  expect(seen.errors).toEqual([]);
});

test("fewer than three routes explains why", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, fixture(SEATTLE_WENATCHEE));
  await expect(page.getByText(/^Only 2 distinct truck routes found/)).toBeVisible();
  await expect(page.getByRole("list", { name: "Routes" }).getByRole("listitem")).toHaveCount(2);
  await mapSettled(page);
  await shot(page, info, "6-fewer-routes");
  expect(seen.errors).toEqual([]);
});

test("all routes blocked recommends none", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, allBlocked());
  await expect(page.getByText("Do not depart at this time", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Recommended:/)).toHaveCount(0);
  await expect(page.getByText("Blocked: No Travel")).toHaveCount(3);
  await mapSettled(page);
  await shot(page, info, "7-all-blocked");
  expect(seen.errors).toEqual([]);
});

test("provider error has a retry", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  const requests = await runExample(page, {
    code: "open_meteo_rate_limited",
    message: "Open-Meteo is limiting our requests right now. Try again in a minute.",
  }, 503);
  await expect(page.getByText("Analysis failed")).toBeVisible();
  await expect(page.getByText("Open-Meteo is limiting our requests right now. Try again in a minute.")).toBeVisible();
  await mapSettled(page);
  await shot(page, info, "8-error");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(seen.errors).toEqual([]);
});

test("server field error appears beside the field", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, { code: "departure_beyond_forecast", message: "Weather forecasts reach 16 days ahead.", field: "departure" }, 400);
  await expect(page.locator("#departure-helper-text")).toHaveText("Weather forecasts reach 16 days ahead.");
  await expect(page.getByText("Analysis failed")).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

// ---------------------------------------------------------------- heatmap

type HeatWindow = { __heat?: { times: number[]; field: { coordinates: [number, number][]; width: number; height: number; x0: number; x1: number; y0: number; y1: number } } };

async function heatReady(page: Page) {
  await expect(page.getByRole("slider")).toBeEnabled();
  await page.waitForFunction(() => !!(window as unknown as HeatWindow).__heat);
  await mapSettled(page);
}

/** Moves the slider with the keyboard and waits for the redraw. */
async function goToHour(page: Page, hour: number) {
  const slider = page.getByRole("slider");
  await slider.focus();
  await page.keyboard.press("Home");
  for (let h = 0; h < hour; h += 6) await page.keyboard.press("PageUp");
  await expect(page.locator("#hour-label")).toContainText(`+${hour} h`);
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await mapSettled(page);
}

for (const [trip, file] of [["calm", CHICAGO_LA], ["risky", DENVER_CASPER]] as const) {
  test(`heatmap at 0, 24 and 48 hours: ${trip} trip`, async ({ page }, info) => {
    const seen = await setup(page);
    await page.goto("/");
    await runExample(page, fixture(file));
    await heatReady(page);
    // Every route has its label on the map, without overlaps hiding any.
    const labels = await page.evaluate(() =>
      (window as unknown as { __map: { queryRenderedFeatures(o: object): unknown[] } }).__map.queryRenderedFeatures({ layers: ["route-labels"] }).length);
    expect(labels).toBe(3);
    for (const h of [0, 24, 48]) {
      await goToHour(page, h);
      await shot(page, info, `9-heatmap-${trip}-${String(h).padStart(2, "0")}h`);
    }
    await expect(page.getByText(/^Shading: weather (everywhere )?at this hour/).filter({ visible: true })).toBeVisible();
    expect(seen.errors).toEqual([]);
  });
}

test("dragging the slider makes no requests and draws fast", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "measured once, on the desktop size");
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, fixture(CHICAGO_LA));
  await heatReady(page);
  const requests: string[] = [];
  page.on("request", (r) => requests.push(r.url()));
  await page.evaluate(() => { (window as unknown as HeatWindow).__heat!.times.length = 0; });

  const thumb = page.getByRole("slider");
  const rail = (await page.locator(".MuiSlider-root").boundingBox())!;
  const start = (await thumb.boundingBox())!;
  await page.mouse.move(start.x + start.width / 2, start.y + start.height / 2);
  await page.mouse.down();
  for (let i = 0; i <= 240; i++) {
    const t = i <= 120 ? i / 120 : (240 - i) / 120; // to the end and back
    await page.mouse.move(rail.x + t * rail.width, rail.y + rail.height / 2);
  }
  await page.mouse.up();
  await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));

  const times = await page.evaluate(() => (window as unknown as HeatWindow).__heat!.times);
  const sorted = [...times].sort((a, b) => a - b);
  const stats = {
    frames: times.length,
    medianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(2),
    p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
    worstMs: +sorted[sorted.length - 1].toFixed(2),
    requestsWhileDragging: requests.length,
  };
  fs.writeFileSync(`${SHOTS}/drag-performance.json`, JSON.stringify(stats, null, 1));
  info.annotations.push({ type: "drag", description: JSON.stringify(stats) });
  expect(requests).toEqual([]);
  expect(times.length).toBeGreaterThan(50);
  expect(stats.medianMs).toBeLessThan(8);
  expect(seen.errors).toEqual([]);
});

test("the heatmap canvas lines up with the map", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, fixture(CHICAGO_LA));
  await heatReady(page);
  const check = await page.evaluate(() => {
    type M = { getSource(id: string): { coordinates: number[][] }; project(ll: number[]): { x: number; y: number } };
    const map = (window as unknown as { __map: M }).__map;
    const field = (window as unknown as HeatWindow).__heat!.field;
    const source = map.getSource("heatmap").coordinates;
    // Where MapLibre draws a canvas pixel: it stretches the canvas linearly between its corners on screen.
    const tl = map.project(field.coordinates[0]), br = map.project(field.coordinates[2]);
    const mercX = (lon: number) => (lon + 180) / 360;
    const mercY = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
    const worst = [[-87.63, 41.88], [-104.99, 39.74], [-118.24, 34.05]].reduce((err, [lon, lat]) => {
      const px = ((mercX(lon) - field.x0) / (field.x1 - field.x0));
      const py = ((mercY(lat) - field.y0) / (field.y1 - field.y0));
      const onCanvas = { x: tl.x + px * (br.x - tl.x), y: tl.y + py * (br.y - tl.y) };
      const onMap = map.project([lon, lat]);
      return Math.max(err, Math.hypot(onCanvas.x - onMap.x, onCanvas.y - onMap.y));
    }, 0);
    return { same: JSON.stringify(source) === JSON.stringify(field.coordinates), worstPx: worst };
  });
  expect(check.same).toBe(true);
  expect(check.worstPx).toBeLessThan(1);
  expect(seen.errors).toEqual([]);
});

test("a heatmap failure keeps the routes and offers a retry", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, fixture(SEATTLE_WENATCHEE)); // saved without a heatmap: the server answers 503
  await expect(page.getByText("Weather map unavailable")).toBeVisible();
  await expect(page.getByText(/Open-Meteo is limiting our requests right now\. Try again in a minute\. The routes above are not affected\./)).toBeVisible();
  await expect(page.getByRole("list", { name: "Routes" }).getByRole("listitem")).toHaveCount(2);
  await expect(page.getByText("Recommended: Route A")).toBeVisible();
  await mapSettled(page);
  await shot(page, info, "10-heatmap-error");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test("slider keys and touch", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, fixture(DENVER_CASPER));
  await heatReady(page);
  const slider = page.getByRole("slider");
  await slider.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("#hour-label")).toContainText("+1 h");
  await expect(page.locator("#hour-label")).toContainText("Thu 04:00 MST at origin");
  await page.keyboard.press("End");
  await expect(page.locator("#hour-label")).toContainText("+48 h");
  await expect(slider).toHaveAttribute("aria-valuetext", /\+48 h, Sat 03:00 MST/);
  if (info.project.name === "phone") {
    const rail = (await page.locator(".MuiSlider-root").boundingBox())!;
    await page.touchscreen.tap(rail.x + rail.width / 2, rail.y + rail.height / 2);
    await expect(page.locator("#hour-label")).toContainText("+24 h");
  }
  expect(seen.errors).toEqual([]);
});
