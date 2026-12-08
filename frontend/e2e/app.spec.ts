import fs from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

// Saved real responses from the analyze endpoint (weather fetched on 2026-12-07/08).
const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const DENVER_CASPER = "analysis-denver-casper.json"; // Route C has 25 Severe miles; B is recommended
const SEATTLE_WENATCHEE = "analysis-seattle-wenatchee.json"; // HERE found only 2 routes
const SHOTS = process.env.SHOTS ?? "test-results/screenshots";

const PLACES = [
  { id: "p-chi", label: "Chicago, IL, United States", lat: 41.88425, lon: -87.63245, timeZone: "America/Chicago" },
  { id: "p-chh", label: "Chicago Heights, IL, United States", lat: 41.50615, lon: -87.63560, timeZone: "America/Chicago" },
];

type Console = { errors: string[] };

async function setup(page: Page): Promise<Console> {
  const seen: Console = { errors: [] };
  page.on("console", (m) => m.type() === "error" && seen.errors.push(m.text()));
  page.on("pageerror", (e) => seen.errors.push(e.message));
  await page.route("**/api/places**", (r) => r.fulfill({ json: { results: PLACES } }));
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

/** A visible point on `route` that is as far as possible from every other route, on screen. */
async function pointOnlyOn(page: Page, route: Line, others: Line[]) {
  const box = (await page.getByTestId("map").boundingBox())!;
  let best = { x: 0, y: 0, gap: -1 };
  for (const ll of route.geometry.filter((_, i) => i % 5 === 0)) {
    const p = await onMap(page, ll);
    // Stay clear of the edges, the legend and the zoom buttons.
    if (p.x < box.x + 40 || p.x > box.x + box.width - 60 || p.y < box.y + 60 || p.y > box.y + box.height - 60) continue;
    let gap = Infinity;
    for (const o of others) for (const q of o.geometry) gap = Math.min(gap, Math.hypot(q[0] - ll[0], q[1] - ll[1]));
    if (gap > best.gap) best = { ...p, gap };
  }
  expect(best.gap).toBeGreaterThan(0);
  return best;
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
  // The browser logs failed requests itself; only those are allowed here.
  expect(seen.errors.filter((e) => !e.includes("503"))).toEqual([]);
});

test("server field error appears beside the field", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/");
  await runExample(page, { code: "departure_beyond_forecast", message: "Weather forecasts reach 16 days ahead.", field: "departure" }, 400);
  await expect(page.locator("#departure-helper-text")).toHaveText("Weather forecasts reach 16 days ahead.");
  await expect(page.getByText("Analysis failed")).toHaveCount(0);
  expect(seen.errors.filter((e) => !e.includes("400"))).toEqual([]);
});
