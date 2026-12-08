import fs from "node:fs";
import { expect, test, type Page, type TestInfo } from "@playwright/test";

// Saved real responses from the analyze and heatmap endpoints (weather fetched on 2026-12-08).
const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8"));
const DENVER_CASPER = "analysis-denver-casper.json"; // Route C has 25 Severe miles; B is recommended on average risk
const CHICAGO_LA = "analysis-chicago-la.json"; // calm, 2,000 miles
const SEATTLE_WENATCHEE = "analysis-seattle-wenatchee.json"; // HERE found only 2 routes; saved without a heatmap
const HEATMAPS = Object.fromEntries(
  ["heatmap-denver-casper.json", "heatmap-chicago-la.json"].map((n) => {
    const h = fixture(n);
    return [h.analysisId, h];
  }),
);
const HEATMAP_DOWN = { code: "open_meteo_rate_limited", message: "Open-Meteo is limiting our requests right now. Try again in a minute." };
const SHOTS = process.env.SHOTS ?? "test-results/screenshots";

type Analysis = {
  analysisId: string;
  origin: { label: string; lat: number; lon: number };
  destination: { label: string; lat: number; lon: number };
  departure: { utc: string; local: string; timeZone: string };
  loadLb: number;
  intervalMiles: number;
  routes: { id: string; name: string; durationSeconds: number; arrival: { local: string; timeZone: string }; geometry: [number, number][]; checkpoints: { lon: number; lat: number; miles: number }[]; worstCheckpoint: number }[];
};
type Seen = { errors: string[]; places: unknown[] };

async function setup(page: Page): Promise<Seen> {
  const seen: Seen = { errors: [], places: [] };
  // The browser logs every failed response itself; tests that return errors on purpose expect those.
  page.on("console", (m) => m.type() === "error" && !m.text().startsWith("Failed to load resource") && seen.errors.push(m.text()));
  page.on("pageerror", (e) => seen.errors.push(e.message));
  await page.route("**/api/places**", (r) => r.fulfill({ json: { results: seen.places } }));
  await page.route("**/api/trips/heatmap", (r) => {
    const h = HEATMAPS[r.request().postDataJSON().analysisId];
    return h ? r.fulfill({ json: h }) : r.fulfill({ status: 503, json: HEATMAP_DOWN });
  });
  return seen;
}

function answerAnalyze(page: Page, body: unknown, status = 200) {
  const requests: Record<string, unknown>[] = [];
  page.route("**/api/trips/analyze", async (r) => {
    requests.push(r.request().postDataJSON());
    await r.fulfill({ status, json: body });
  });
  return requests;
}

/**
 * Enters a saved trip in the form as a user would and runs it. The browser clock is set to just
 * before the saved departure, so the trip summary, results and slider all agree, whenever this runs.
 */
async function runTrip(page: Page, seen: Seen, a: Analysis, response: unknown = a, status = 200) {
  await page.clock.setFixedTime(new Date(Date.parse(a.departure.utc) - 2 * 3_600_000));
  await page.goto("/");
  const requests = answerAnalyze(page, response, status);
  const place = (p: Analysis["origin"], zone: string) => ({ id: p.label, label: p.label, lat: p.lat, lon: p.lon, timeZone: zone });
  for (const [field, p, zone] of [["Origin", a.origin, a.departure.timeZone], ["Destination", a.destination, a.routes[0].arrival.timeZone]] as const) {
    seen.places = [place(p, zone)];
    await page.getByLabel(field).fill(p.label.slice(0, 4));
    await page.getByRole("option", { name: p.label }).click();
  }
  await page.getByLabel("Departure").fill(a.departure.local.slice(0, 16));
  await page.getByLabel("Cargo weight").fill(String(a.loadLb));
  await page.getByRole("button", { name: `${a.intervalMiles} mi`, exact: true }).click();
  await page.getByRole("button", { name: "Analyze routes" }).click();
  return requests;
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

type MapHandle = {
  loaded(): boolean; isMoving(): boolean; areTilesLoaded(): boolean;
  project(ll: number[]): { x: number; y: number };
  queryRenderedFeatures(a?: unknown, b?: unknown): { properties: Record<string, unknown>; geometry: { coordinates: number[] } }[];
  getSource(id: string): { coordinates: number[][] };
};

async function mapSettled(page: Page) {
  await page.waitForFunction(() => {
    const m = (window as unknown as { __map?: MapHandle }).__map;
    return !!m && m.loaded() && !m.isMoving() && m.areTilesLoaded();
  }, null, { timeout: 20_000 });
}

/** Screen position of a [lon, lat] on the map. */
async function onMap(page: Page, lonLat: [number, number]) {
  const p = await page.evaluate((ll) => (window as unknown as { __map: MapHandle }).__map.project(ll), lonLat);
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
    if (p.x < box.x + 40 || p.x > box.x + box.width - 60 || p.y < box.y + 60 || p.y > overlayTop - 20) continue;
    let gap = Infinity;
    for (const o of others) for (const q of o.geometry) gap = Math.min(gap, Math.hypot(q[0] - ll[0], q[1] - ll[1]));
    candidates.push({ ...p, gap });
  }
  candidates.sort((a, b) => b.gap - a.gap);
  for (const c of candidates) {
    const underLabel = await page.evaluate(([x, y, left, top]) => {
      const m = (window as unknown as { __map: MapHandle }).__map;
      return m.queryRenderedFeatures([[x - left - 8, y - top - 8], [x - left + 8, y - top + 8]], { layers: ["route-labels"] }).length > 0;
    }, [c.x, c.y, box.x, box.y]);
    if (!underLabel) return c;
  }
  throw new Error("no clear point on the route");
}

const cards = (page: Page) => page.getByRole("list", { name: "Routes" }).getByRole("listitem");

// ---------------------------------------------------------------- form and results

test("first screen: example trips are visible, look clickable and respond to hover and keyboard", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Weather-Aware Truck Routing" })).toBeVisible();
  await expect(page.getByText(/HERE key|version/i)).toHaveCount(0);
  await expect(page.getByText("Departs tomorrow at 08:00 local time and runs immediately.")).toBeVisible();
  const buttons = page.getByRole("button", { name: /^Run example trip:/ });
  await expect(buttons).toHaveCount(3);
  const viewport = page.viewportSize()!;
  for (const b of await buttons.all()) {
    const box = (await b.boundingBox())!;
    expect(box.y + box.height, "visible without scrolling").toBeLessThanOrEqual(viewport.height);
  }
  // Above the form.
  expect((await buttons.first().boundingBox())!.y).toBeLessThan((await page.getByLabel("Origin", { exact: true }).boundingBox())!.y);
  await mapSettled(page);
  await shot(page, info, "01-empty");
  const first = buttons.first();
  const before = await first.evaluate((el) => getComputedStyle(el).backgroundColor);
  await first.hover();
  await expect.poll(() => first.evaluate((el) => getComputedStyle(el).backgroundColor)).not.toBe(before);
  await page.mouse.move(0, 0);
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  const focused = page.locator(":focus");
  await expect(focused).toHaveAttribute("aria-label", /^Run example trip:/);
  await expect.poll(() => focused.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe("solid");
  expect(seen.errors).toEqual([]);
});

test("Analyze routes stays in view on desktop without covering fields; usable on a phone with the keyboard open", async ({ page }, info) => {
  const seen = await setup(page);
  if (info.project.name === "desktop") await page.setViewportSize({ width: 1366, height: 600 });
  await page.goto("/");
  const viewport = page.viewportSize()!;
  const button = page.getByRole("button", { name: "Analyze routes" });
  await expect(button).toHaveCount(1); // only one is shown at each size

  if (info.project.name === "phone") {
    // The on-screen keyboard leaves about 480 px; the focused field and the button must still be reachable.
    await page.setViewportSize({ width: 390, height: 480 });
    const weight = page.getByLabel("Cargo weight");
    await weight.focus();
    await weight.scrollIntoViewIfNeeded();
    const w = (await weight.boundingBox())!;
    expect(w.y >= 0 && w.y + w.height <= 480).toBe(true);
    await button.scrollIntoViewIfNeeded();
    const b = (await button.boundingBox())!;
    expect(b.y >= 0 && b.y + b.height <= 480).toBe(true);
  } else {
    const box = (await button.boundingBox())!;
    expect(box.y + box.height, "visible without scrolling").toBeLessThanOrEqual(viewport.height);
    await button.click(); // empty form: every field shows an error
    await expect(page.getByText("Enter the cargo weight in pounds.")).toBeVisible();
    const footerTop = (await button.boundingBox())!.y - 12;
    const parts = page.locator("#origin, #destination, #departure, #loadLb, [id$='-helper-text'], [aria-labelledby='interval-label']");
    expect(await parts.count()).toBeGreaterThan(6);
    for (const part of await parts.all()) {
      await part.scrollIntoViewIfNeeded();
      const r = (await part.boundingBox())!;
      expect(r.y + r.height, "a field or message can always be scrolled clear of the button").toBeLessThanOrEqual(footerTop);
    }
    expect((await button.boundingBox())!.y + 1).toBeGreaterThan(footerTop); // the button itself did not move
  }
  expect(seen.errors).toEqual([]);
});

test("example buttons match: names on one line, equal heights", async ({ page }) => {
  await setup(page);
  await page.goto("/");
  const names = page.getByTestId("example-name");
  await expect(names).toHaveCount(3);
  for (const n of await names.all()) {
    expect(await n.evaluate((el) => el.scrollWidth <= el.clientWidth + 0.5 && el.getBoundingClientRect().height < 20)).toBe(true);
    expect(await n.evaluate((el) => el.getBoundingClientRect().right <= el.closest("button")!.getBoundingClientRect().right)).toBe(true);
  }
  const heights = await Promise.all((await page.getByRole("button", { name: /^Run example trip:/ }).all()).map(async (b) => (await b.boundingBox())!.height));
  expect(Math.max(...heights) - Math.min(...heights)).toBeLessThan(0.5);
});

/** Each example name, as drawn: its text's own box, the button's box and the button's side padding. */
async function exampleNameFit(page: Page) {
  return page.getByTestId("example-name").evaluateAll((els) => els.map((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const text = range.getBoundingClientRect();
    const button = el.closest("button")!.getBoundingClientRect();
    const icon = el.previousElementSibling!.getBoundingClientRect();
    return {
      name: el.textContent,
      left: Math.round((icon.left - button.left) * 10) / 10,
      right: Math.round((button.right - text.right) * 10) / 10,
      oneLine: text.height < 20 && el.scrollWidth <= el.clientWidth + 0.5,
      height: button.height,
    };
  }));
}

test("example names fit their buttons with padding on both sides, on the first screen and beside the panel's scrollbar", async ({ page }, info) => {
  const seen = await setup(page);
  await runTrip(page, seen, fixture(DENVER_CASPER));
  await expect(page.getByText("Recommended: Route B")).toBeVisible();
  const examples = page.getByRole("region", { name: "Other example trips" });
  await examples.scrollIntoViewIfNeeded();
  if (info.project.name !== "phone") {
    // The results panel scrolls, and its scrollbar takes width from the buttons.
    const scrollbar = await examples.evaluate((el) => {
      let p = el.parentElement;
      while (p && !(p.scrollHeight > p.clientHeight && getComputedStyle(p).overflowY === "auto")) p = p.parentElement;
      return p ? p.offsetWidth - p.clientWidth : 0;
    });
    expect(scrollbar, "the panel's scrollbar is showing").toBeGreaterThan(0);
  }
  for (const where of ["results", "first screen"]) {
    if (where === "first screen") await page.goto("/");
    const fit = await exampleNameFit(page);
    expect(fit).toHaveLength(3);
    for (const f of fit) {
      expect(f.oneLine, `${where}: ${f.name} on one line`).toBe(true);
      expect(f.left, `${where}: ${f.name} left padding`).toBeGreaterThanOrEqual(5);
      expect(f.right, `${where}: ${f.name} right padding`).toBeGreaterThanOrEqual(5);
    }
    const heights = fit.map((f) => f.height);
    expect(Math.max(...heights) - Math.min(...heights), `${where}: equal heights`).toBeLessThan(0.5);
  }
  expect(seen.errors).toEqual([]);
});

test("the page itself never scrolls: first screen, loading, results, edit form and error", async ({ page }) => {
  const seen = await setup(page);
  const overflow = () => page.evaluate(() => {
    const e = document.scrollingElement!;
    return { x: e.scrollWidth - e.clientWidth, y: e.scrollHeight - e.clientHeight };
  });
  await page.goto("/");
  await expect(page.getByRole("button", { name: /^Run example trip:/ }).first()).toBeVisible();
  expect(await overflow(), "first screen").toEqual({ x: 0, y: 0 });

  let release = () => {};
  let fail = false;
  await page.route("**/api/trips/analyze", async (r) => {
    if (fail) return r.fulfill({ status: 503, json: HEATMAP_DOWN });
    await new Promise<void>((done) => (release = done));
    await r.fulfill({ json: fixture(CHICAGO_LA) });
  });
  await page.getByRole("button", { name: /Chicago → Los Angeles/ }).click();
  await expect(page.getByText("Finding truck routes and checking the weather…")).toBeVisible();
  expect(await overflow(), "loading").toEqual({ x: 0, y: 0 });

  release();
  await expect(page.getByText("Recommended: Route A")).toBeVisible();
  await expect(page.getByRole("slider")).toBeEnabled();
  expect(await overflow(), "results").toEqual({ x: 0, y: 0 });

  await page.getByRole("button", { name: "Edit trip" }).click();
  await expect(page.getByRole("button", { name: "Back to results" })).toBeVisible();
  expect(await overflow(), "edit form").toEqual({ x: 0, y: 0 });

  fail = true;
  await page.getByRole("button", { name: "Analyze routes" }).click();
  await expect(page.getByText("Analysis failed")).toBeVisible();
  expect(await overflow(), "error").toEqual({ x: 0, y: 0 });
  expect(seen.errors).toEqual([]);
});

test("every failure has a clear message", async ({ page }) => {
  const errors: string[] = [];
  const a = fixture(DENVER_CASPER);
  /** Fresh routes for each step; console errors are collected across all of them. */
  async function fresh() {
    await page.unrouteAll({ behavior: "ignoreErrors" });
    const st = await setup(page);
    st.errors = errors;
    return st;
  }
  // Server answers, worded exactly as the API sends them (checked in backend/tests/api).
  const cases: [string, number, Record<string, string>, (p: Page) => Promise<void>][] = [
    ["same place", 400, { code: "invalid_input", message: "Origin and destination are the same place.", field: "destination" },
      async (p) => expect(p.locator("#destination-helper-text")).toHaveText("Origin and destination are the same place.")],
    ["beyond the forecast", 400, { code: "departure_beyond_forecast", message: "Weather forecasts reach 16 days ahead. Choose a departure no later than Mon Dec 21, 23:00 MST.", field: "departure" },
      async (p) => expect(p.locator("#departure-helper-text")).toContainText("Weather forecasts reach 16 days ahead.")],
    ["no road route", 422, { code: "no_route", message: "No truck route was found between these places. Check that both can be reached by road." },
      async (p) => expect(p.getByRole("alert")).toContainText("No truck route was found between these places. Check that both can be reached by road.")],
    ["HERE failing", 502, { code: "here_unavailable", message: "HERE did not respond. Try again shortly." },
      async (p) => expect(p.getByRole("alert")).toContainText("HERE did not respond. Try again shortly.")],
    ["Open-Meteo failing", 503, HEATMAP_DOWN,
      async (p) => expect(p.getByRole("alert")).toContainText("Open-Meteo is limiting our requests right now.")],
    ["rate limit", 429, { code: "rate_limited", message: "Too many requests. Try again in 42 seconds." },
      async (p) => expect(p.getByRole("alert")).toContainText("Too many requests. Try again in 42 seconds.")],
  ];
  for (const [name, status, body, check] of cases) {
    await test.step(name, async () => {
      await runTrip(page, await fresh(), a, body, status);
      await check(page);
    });
  }

  await test.step("past departure and weight, checked in the form", async () => {
    const seen = await fresh();
    await page.clock.setFixedTime(new Date(Date.parse(a.departure.utc) + 3 * 3_600_000)); // the saved departure is now past
    await page.goto("/");
    seen.places = [{ id: "d", label: a.origin.label, lat: a.origin.lat, lon: a.origin.lon, timeZone: a.departure.timeZone }];
    await page.getByLabel("Origin", { exact: true }).fill("Denv");
    await page.getByRole("option", { name: a.origin.label }).click();
    await page.getByLabel("Departure").fill(a.departure.local.slice(0, 16));
    for (const [load, message] of [["0", "Cargo weight must be above 0 lb."], ["90000", "Cargo weight can be at most 80,000 lb."]]) {
      await page.getByLabel("Cargo weight").fill(load);
      await page.getByRole("button", { name: "Analyze routes" }).click();
      await expect(page.locator("#loadLb-helper-text")).toHaveText(message);
      await expect(page.locator("#departure-helper-text")).toHaveText("Departure is in the past. Choose a time from now on.");
    }
  });

  await test.step("expired analysis when the heatmap loads", async () => {
    const seen = await fresh();
    await page.route("**/api/trips/heatmap", (r) => r.fulfill({ status: 410, json: { code: "analysis_expired", message: "This analysis has expired. Run it again.", field: "analysisId" } }));
    const requests = await runTrip(page, seen, a);
    await expect(page.getByText("This analysis has expired. Run it again.")).toBeVisible();
    await expect(page.getByText("Recommended: Route B")).toBeVisible(); // the routes stay
    await page.getByRole("button", { name: "Run again" }).click();
    await expect.poll(() => requests.length).toBe(2);
  });
  expect(errors).toEqual([]);
});

test("form shows field errors and the origin's time zone", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Analyze routes" }).click();
  await expect(page.getByText("Choose an origin from the suggestions.")).toBeVisible();
  await expect(page.getByText("Enter the cargo weight in pounds.")).toBeVisible();
  seen.places = [{ id: "p", label: "Chicago, IL, United States", lat: 41.88, lon: -87.63, timeZone: "America/Chicago" }];
  await page.getByLabel("Origin", { exact: true }).fill("Chic");
  await page.getByRole("option", { name: "Chicago, IL, United States" }).click();
  await expect(page.getByText(/^C[SD]T$/)).toBeVisible();
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  await page.getByLabel("Departure").fill(`${tomorrow}T09:30`);
  await expect(page.getByText("Local time at the origin (America/Chicago)")).toBeVisible();
  await page.getByLabel("Cargo weight").fill("50000");
  await expect(page.getByText(/may need an overweight permit/)).toBeVisible();
  await shot(page, info, "02-field-errors");
  expect(seen.errors).toEqual([]);
});

test("loading state", async ({ page }, info) => {
  const seen = await setup(page);
  await page.goto("/");
  let release = () => {};
  await page.route("**/api/trips/analyze", async (r) => {
    await new Promise<void>((done) => (release = done));
    await r.fulfill({ json: fixture(CHICAGO_LA) });
  });
  await page.getByRole("button", { name: /Chicago → Los Angeles/ }).click();
  await expect(page.getByText("Finding truck routes and checking the weather…")).toBeVisible();
  await expect(page.getByTestId("trip-summary")).toBeVisible();
  await mapSettled(page);
  await shot(page, info, "03-loading");
  release();
  await expect(page.getByText("Recommended: Route A")).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test("an example button fills the form, runs, and folds the form into a summary", async ({ page }) => {
  const seen = await setup(page);
  await page.goto("/");
  const requests = answerAnalyze(page, fixture(CHICAGO_LA));
  await page.getByRole("button", { name: /Chicago → Los Angeles/ }).click();
  await expect(page.getByText("Recommended: Route A")).toBeVisible();
  const sent = requests[0] as { departure: string; loadLb: number; intervalMiles: number };
  expect(sent.departure).toMatch(/^\d{4}-\d\d-\d\dT08:00$/);
  expect(new Date(sent.departure + ":00Z").getTime()).toBeGreaterThan(Date.now());
  expect([sent.loadLb, sent.intervalMiles]).toEqual([42000, 25]);
  await expect(page.getByTestId("trip-summary")).toHaveText(/^Chicago → Los Angeles · \w{3} \d+, 08:00 C[SD]T · 42k lb · 25 mi$/);
  await expect(page.getByLabel("Origin", { exact: true })).toHaveCount(0);
  // The examples stay available after a result.
  await expect(page.getByRole("button", { name: /Salt Lake City → Denver/ })).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test("results, route selection on the map and checkpoint popup", async ({ page }, info) => {
  const seen = await setup(page);
  const a = fixture(DENVER_CASPER);
  await runTrip(page, seen, a);
  await expect(page.getByText("Recommended: Route B")).toBeVisible();
  const summary = page.getByTestId("trip-summary");
  await expect(summary).toHaveText("Denver → Casper · Dec 10, 03:00 MST · 42k lb · 25 mi");
  // It fits on one line without being cut off.
  expect(await summary.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  // The recommendation is at the top of the panel, without scrolling.
  const banner = (await page.getByRole("status").filter({ hasText: "Recommended: Route B" }).boundingBox())!;
  const panelTop = info.project.name === "phone" ? (await page.getByTestId("map").boundingBox())!.height : 0;
  expect(banner.y - panelTop).toBeLessThan(150);

  await expect(cards(page)).toHaveCount(3);
  await expect(cards(page).first()).toContainText("Recommended");
  // B is slower than the fastest route (A), so the reason compares the two; the numbers are on the cards.
  await expect(page.getByText("Lower risk than the fastest route (A): average 0.27 against 0.36, for 19 more minutes.")).toBeVisible();
  await expect(cards(page).nth(0)).toContainText("0.27");
  await expect(cards(page).nth(1)).toContainText("0.36");
  // Every risk level name is shown in full, and all three cards fit on a 1366 x 650 laptop.
  for (const name of await page.getByTestId("level-name").all()) {
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= el.closest("[role=listitem]")!.getBoundingClientRect().right)).toBe(true);
  }
  await expect(page.getByTestId("level-name").filter({ hasText: /^No Travel$/ })).toHaveCount(3);
  if (info.project.name === "laptop") {
    const last = (await cards(page).nth(2).boundingBox())!;
    expect(last.y + last.height).toBeLessThanOrEqual(650);
  }
  await mapSettled(page);
  await shot(page, info, "04-results");

  // Clicking a thinner route on the map selects it; its card then shows the worst checkpoint.
  const routeC = a.routes.find((r: { id: string }) => r.id === "C");
  const p = await pointOnlyOn(page, routeC, a.routes.filter((r: { id: string }) => r.id !== "C"));
  await page.mouse.click(p.x, p.y);
  await expect(page.getByRole("button", { name: /Route C\. Show on map/ })).toHaveAttribute("aria-pressed", "true");
  await expect(cards(page).nth(2)).toContainText("Worst: Severe: 36.1 mph wind with a 42,000 lb load at mile 125");

  await mapSettled(page);
  const worst = routeC.checkpoints[routeC.worstCheckpoint];
  const q = await onMap(page, [worst.lon, worst.lat]);
  await page.mouse.click(q.x, q.y);
  const popup = page.locator(".maplibregl-popup");
  await expect(popup).toContainText(`Route C · mile ${Math.round(worst.miles)}`);
  await expect(popup).toContainText("Severe");
  await expect(popup).toContainText(/Arrives \w{3} \w{3} \d+, \d\d:\d\d M[SD]T/);
  await shot(page, info, "05-popup");
  expect(seen.errors).toEqual([]);
});

test("Edit trip reopens the form with the entered values", async ({ page }, info) => {
  const seen = await setup(page);
  const a = fixture(DENVER_CASPER);
  await runTrip(page, seen, a);
  await expect(page.getByText("Recommended: Route B")).toBeVisible();
  await page.getByRole("button", { name: "Edit trip" }).click();
  await expect(page.getByLabel("Origin", { exact: true })).toHaveValue("Denver, CO, United States");
  await expect(page.getByLabel("Destination", { exact: true })).toHaveValue("Casper, WY, United States");
  await expect(page.getByLabel("Departure")).toHaveValue("2026-12-10T03:00");
  await expect(page.getByLabel("Cargo weight")).toHaveValue("42000");
  await expect(page.getByRole("button", { name: "25 mi", exact: true })).toHaveAttribute("aria-pressed", "true");
  await shot(page, info, "06-edit-trip");
  await page.getByRole("button", { name: "Back to results" }).click();
  await expect(page.getByTestId("trip-summary")).toBeVisible();
  await expect(page.getByText("Recommended: Route B")).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test("every arrival shown is departure plus the time shown", async ({ page }) => {
  const seen = await setup(page);
  for (const file of [DENVER_CASPER, CHICAGO_LA, SEATTLE_WENATCHEE]) {
    const a: Analysis = fixture(file);
    await runTrip(page, seen, a);
    await expect(cards(page)).toHaveCount(a.routes.length);
    const [dh, dm] = a.departure.local.slice(11, 16).split(":").map(Number);
    // UTC offset in minutes of a zone at the departure instant (no DST change within these trips).
    const offset = (zone: string) => {
      const name = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" })
        .formatToParts(new Date(a.departure.utc)).find((x) => x.type === "timeZoneName")!.value;
      const m = name.match(/GMT([+-])(\d\d):(\d\d)/);
      return m ? (m[1] === "-" ? -1 : 1) * (Number(m[2]) * 60 + Number(m[3])) : 0;
    };
    for (const [i, r] of a.routes.entries()) {
      const text = (await cards(page).nth(i).textContent())!;
      const dur = text.match(/(\d+) h(?: (\d+) min)?|(\d+) min/)!;
      const minutes = dur[3] ? Number(dur[3]) : Number(dur[1]) * 60 + Number(dur[2] ?? 0);
      const [, ah, am] = text.match(/arrives \w{3} (\d\d):(\d\d)/)!.map(Number);
      const shift = offset(r.arrival.timeZone) - offset(a.departure.timeZone);
      const expected = (((dh * 60 + dm + minutes + shift) % 1440) + 1440) % 1440;
      expect(ah * 60 + am, `${file} ${r.name}: ${a.departure.local.slice(11, 16)} + ${minutes} min`).toBe(expected);
    }
  }
  expect(seen.errors).toEqual([]);
});

test("fewer than three routes explains why", async ({ page }, info) => {
  const seen = await setup(page);
  await runTrip(page, seen, fixture(SEATTLE_WENATCHEE));
  await expect(page.getByText(/^Only 2 distinct truck routes found/)).toBeVisible();
  await expect(cards(page)).toHaveCount(2);
  await mapSettled(page);
  await shot(page, info, "07-fewer-routes");
  expect(seen.errors).toEqual([]);
});

test("all routes blocked recommends none", async ({ page }, info) => {
  const seen = await setup(page);
  await runTrip(page, seen, fixture(DENVER_CASPER), allBlocked());
  await expect(page.getByText("Do not depart at this time", { exact: true })).toBeVisible();
  await expect(page.getByText(/^Recommended:/)).toHaveCount(0);
  await expect(page.getByText("Blocked: No Travel")).toHaveCount(3);
  await mapSettled(page);
  await shot(page, info, "08-all-blocked");
  expect(seen.errors).toEqual([]);
});

test("provider error has a retry", async ({ page }, info) => {
  const seen = await setup(page);
  const requests = await runTrip(page, seen, fixture(DENVER_CASPER), HEATMAP_DOWN, 503);
  await expect(page.getByText("Analysis failed")).toBeVisible();
  await expect(page.getByText("Open-Meteo is limiting our requests right now. Try again in a minute.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Edit trip" })).toBeVisible();
  await mapSettled(page);
  await shot(page, info, "09-error");
  await page.getByRole("button", { name: "Try again" }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(seen.errors).toEqual([]);
});

test("a server error about a field reopens the form beside that field", async ({ page }) => {
  const seen = await setup(page);
  await runTrip(page, seen, fixture(DENVER_CASPER), { code: "departure_beyond_forecast", message: "Weather forecasts reach 16 days ahead.", field: "departure" }, 400);
  await expect(page.locator("#departure-helper-text")).toHaveText("Weather forecasts reach 16 days ahead.");
  await expect(page.getByLabel("Origin", { exact: true })).toHaveValue("Denver, CO, United States");
  await expect(page.getByText("Analysis failed")).toHaveCount(0);
  expect(seen.errors).toEqual([]);
});

// ---------------------------------------------------------------- heatmap and map layout

type HeatWindow = { __heat?: { times: number[]; field: { coordinates: [number, number][]; x0: number; x1: number; y0: number; y1: number } } };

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
    await runTrip(page, seen, fixture(file));
    await heatReady(page);
    for (const h of [0, 24, 48]) {
      await goToHour(page, h);
      await shot(page, info, `10-heatmap-${trip}-${String(h).padStart(2, "0")}h`);
    }
    await expect(page.getByText(/^Shading: weather (everywhere )?at this hour/).filter({ visible: true })).toBeVisible();
    expect(seen.errors).toEqual([]);
  });

  test(`map overlays, routes and labels do not cover each other: ${trip} trip`, async ({ page }) => {
    const seen = await setup(page);
    const a: Analysis = fixture(file);
    await runTrip(page, seen, a);
    await heatReady(page);
    const legend = (await page.getByLabel("Risk legend").boundingBox())!;
    const bar = (await page.getByTestId("hour-bar").boundingBox())!;
    const zoom = (await page.locator(".maplibregl-ctrl-top-right").boundingBox())!;
    const overlaps = (r: { x: number; y: number; width: number; height: number }, s: typeof r) =>
      r.x < s.x + s.width && s.x < r.x + r.width && r.y < s.y + s.height && s.y < r.y + r.height;
    expect(overlaps(legend, bar)).toBe(false);

    // No route point sits under the legend, the slider or the zoom buttons.
    const covered = new Set<string>();
    for (const r of a.routes) {
      for (const ll of r.geometry.filter((_, i) => i % 3 === 0)) {
        const p = await onMap(page, ll);
        for (const [name, box] of [["legend", legend], ["slider", bar], ["zoom", zoom]] as const) {
          if (p.x >= box.x && p.x <= box.x + box.width && p.y >= box.y && p.y <= box.y + box.height) covered.add(`${r.name} under ${name}`);
        }
      }
    }
    expect([...covered]).toEqual([]);

    // Every route has a label, clear of the overlay, of each other and of every route line.
    const check = await page.evaluate((routes) => {
      const m = (window as unknown as { __map: MapHandle }).__map;
      const labels = m.queryRenderedFeatures(undefined, { layers: ["route-labels"] }).map((f) => String(f.properties.id));
      let routePointsUnderLabels = 0;
      for (const line of routes) for (const ll of line) {
        const p = m.project(ll);
        if (m.queryRenderedFeatures([p.x, p.y], { layers: ["route-labels"] }).length) routePointsUnderLabels++;
      }
      return { labels, routePointsUnderLabels };
    }, a.routes.map((r) => r.geometry));
    expect(check.labels.sort()).toEqual(a.routes.map((r) => r.id).sort());
    expect(check.routePointsUnderLabels).toBe(0);
    const labelBoxes = await page.evaluate(() => {
      const m = (window as unknown as { __map: MapHandle & { getContainer(): HTMLElement } }).__map;
      const ids = new Set(m.queryRenderedFeatures(undefined, { layers: ["route-labels"] }).map((f) => String(f.properties.id)));
      // Probe a grid: which label (if any) is drawn at each point.
      const { clientWidth: w, clientHeight: h } = m.getContainer();
      const boxes: Record<string, { x0: number; y0: number; x1: number; y1: number }> = {};
      for (let y = 0; y < h; y += 3) for (let x = 0; x < w; x += 3) {
        const hit = m.queryRenderedFeatures([x, y], { layers: ["route-labels"] });
        if (hit.length > 1) return { overlap: true, boxes };
        if (!hit.length) continue;
        const id = String(hit[0].properties.id);
        const b = (boxes[id] ??= { x0: x, y0: y, x1: x, y1: y });
        b.x0 = Math.min(b.x0, x); b.y0 = Math.min(b.y0, y); b.x1 = Math.max(b.x1, x); b.y1 = Math.max(b.y1, y);
      }
      return { overlap: false, boxes, ids: [...ids] };
    });
    expect(labelBoxes.overlap).toBe(false);
    const mapBox = (await page.getByTestId("map").boundingBox())!;
    for (const b of Object.values(labelBoxes.boxes)) expect(mapBox.y + b.y1).toBeLessThan(legend.y);
    expect(seen.errors).toEqual([]);
  });
}

/** Checkpoints drawn in a layer, deduplicated across tiles, as "route:index". A layer outside its
 * zoom range draws nothing, though tiles kept from another zoom can still answer queries. */
async function drawnCheckpoints(page: Page, layer: string) {
  return page.evaluate((l) => {
    const m = (window as unknown as { __map: MapHandle & { getZoom(): number; getLayer(id: string): { isHidden(z: number): boolean } } }).__map;
    if (m.getLayer(l).isHidden(m.getZoom())) return [];
    return [...new Set(m.queryRenderedFeatures(undefined, { layers: [l] }).map((f) => `${f.properties.route}:${f.properties.index}`))];
  }, layer);
}

test("every route's checkpoints are on the map; clicking another route's checkpoint selects it", async ({ page }, info) => {
  const seen = await setup(page);
  const a = fixture(DENVER_CASPER); // 25-mile checkpoints; B is selected
  await runTrip(page, seen, a);
  await heatReady(page);
  // Other routes' dots sit below the selected route's line and dots.
  const order = await page.evaluate(() => (window as unknown as { __map: { getStyle(): { layers: { id: string }[] } } }).__map.getStyle().layers.map((l) => l.id));
  expect(order.indexOf("checkpoints-other")).toBeLessThan(order.indexOf("route-selected"));
  expect(order.indexOf("route-selected")).toBeLessThan(order.indexOf("checkpoints"));
  // At the default zoom every checkpoint of the other routes is drawn.
  const others = a.routes.filter((r: { id: string }) => r.id !== "B");
  const expected = others.flatMap((r: { id: string; checkpoints: unknown[] }) => r.checkpoints.map((_, i) => `${r.id}:${i}`)).sort();
  expect((await drawnCheckpoints(page, "checkpoints-other")).sort()).toEqual(expected);
  expect((await drawnCheckpoints(page, "checkpoints")).every((k) => k.startsWith("B:"))).toBe(true);

  // Click a checkpoint of Route A that is clear of the other routes, labels and the overlay.
  const routeA = a.routes.find((r: { id: string }) => r.id === "A");
  const box = (await page.getByTestId("map").boundingBox())!;
  const overlayTop = (await page.getByLabel("Risk legend").boundingBox())!.y;
  let target: { x: number; y: number; index: number; gap: number } | null = null;
  for (const cp of routeA.checkpoints) {
    const p = await onMap(page, [cp.lon, cp.lat]);
    if (p.x < box.x + 30 || p.x > box.x + box.width - 60 || p.y < box.y + 60 || p.y > overlayTop - 20) continue;
    let gap = Infinity;
    for (const o of a.routes.filter((r: { id: string }) => r.id !== "A")) for (const q of o.geometry) gap = Math.min(gap, Math.hypot(q[0] - cp.lon, q[1] - cp.lat));
    const underLabel = await page.evaluate(([x, y]) => (window as unknown as { __map: MapHandle }).__map
      .queryRenderedFeatures([[x - 10, y - 10], [x + 10, y + 10]], { layers: ["route-labels"] }).length > 0, [p.x - box.x, p.y - box.y]);
    if (!underLabel && (!target || gap > target.gap)) target = { ...p, index: cp.index, gap };
  }
  expect(target).not.toBeNull();
  await page.mouse.click(target!.x, target!.y);
  await expect(page.getByRole("button", { name: /Route A\. Show on map/ })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".maplibregl-popup")).toContainText(`Route A · mile ${Math.round(routeA.checkpoints[target!.index].miles)}`);
  await mapSettled(page);
  await shot(page, info, "12-other-route-checkpoint");
  expect(seen.errors).toEqual([]);
});

test("other routes' checkpoints show at the default zoom at 25 miles, and appear when zoomed in at 10", async ({ page }, info) => {
  const seen = await setup(page);
  const a = fixture(CHICAGO_LA);
  await runTrip(page, seen, a);
  await mapSettled(page);
  expect((await drawnCheckpoints(page, "checkpoints-other")).length).toBeGreaterThan(20);

  test.skip(info.project.name !== "desktop", "the 10-mile case is checked once");
  // Test data only: the same response labelled as a 10-mile analysis, which sets the crowding rule.
  const tenMile = { ...a, analysisId: "ten-mile", intervalMiles: 10 };
  await page.unrouteAll({ behavior: "ignoreErrors" });
  const again = await setup(page);
  again.errors = seen.errors;
  await runTrip(page, again, tenMile);
  await mapSettled(page);
  // Hidden below the zoom where consecutive 10-mile dots are 8 px apart (about 4.9 here), shown above it.
  const jump = (zoom: number) => page.evaluate((z) => (window as unknown as { __map: { jumpTo(o: object): void } }).__map.jumpTo({ center: [-97.5, 36.5], zoom: z }), zoom);
  await jump(4.4);
  await mapSettled(page);
  expect(await drawnCheckpoints(page, "checkpoints-other")).toEqual([]);
  expect((await drawnCheckpoints(page, "checkpoints")).length).toBeGreaterThan(5); // the selected route keeps its dots
  await jump(5.5);
  await mapSettled(page);
  expect((await drawnCheckpoints(page, "checkpoints-other")).length).toBeGreaterThan(0); // zoomed in: shown
  expect(seen.errors).toEqual([]);
});

test("three route cards compare at 1366 x 768 without scrolling", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "a fixed viewport");
  await page.setViewportSize({ width: 1366, height: 768 });
  const seen = await setup(page);
  await runTrip(page, seen, fixture(DENVER_CASPER));
  await page.getByRole("button", { name: /Route C\. Show on map/ }).click(); // the tallest card: Severe miles and a worst line
  for (let i = 0; i < 3; i++) {
    const box = (await cards(page).nth(i).boundingBox())!;
    expect(box.y + box.height, `card ${i + 1} fits`).toBeLessThanOrEqual(768);
  }
  await mapSettled(page);
  await page.screenshot({ path: `${SHOTS}/laptop768-results.png` });
  expect(seen.errors).toEqual([]);
});

test("dragging the slider makes no requests and draws fast", async ({ page }, info) => {
  test.skip(info.project.name !== "desktop", "measured once, on the desktop size");
  const seen = await setup(page);
  await runTrip(page, seen, fixture(CHICAGO_LA));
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
  const sorted = [...times].sort((x, y) => x - y);
  const stats = {
    frames: times.length,
    medianMs: +sorted[Math.floor(sorted.length / 2)].toFixed(2),
    p95Ms: +sorted[Math.floor(sorted.length * 0.95)].toFixed(2),
    worstMs: +sorted[sorted.length - 1].toFixed(2),
    requestsWhileDragging: requests.length,
  };
  fs.writeFileSync(`${SHOTS}/drag-performance.json`, JSON.stringify(stats, null, 1));
  expect(requests).toEqual([]);
  expect(times.length).toBeGreaterThan(50);
  expect(stats.medianMs).toBeLessThan(8);
  expect(seen.errors).toEqual([]);
});

test("the heatmap canvas lines up with the map", async ({ page }) => {
  const seen = await setup(page);
  await runTrip(page, seen, fixture(CHICAGO_LA));
  await heatReady(page);
  const check = await page.evaluate(() => {
    const map = (window as unknown as { __map: MapHandle }).__map;
    const field = (window as unknown as HeatWindow).__heat!.field;
    const source = map.getSource("heatmap").coordinates;
    const tl = map.project(field.coordinates[0]), br = map.project(field.coordinates[2]);
    const mercX = (lon: number) => (lon + 180) / 360;
    const mercY = (lat: number) => { const s = Math.sin((lat * Math.PI) / 180); return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI); };
    const worst = [[-87.63, 41.88], [-104.99, 39.74], [-118.24, 34.05]].reduce((err, [lon, lat]) => {
      const px = (mercX(lon) - field.x0) / (field.x1 - field.x0);
      const py = (mercY(lat) - field.y0) / (field.y1 - field.y0);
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
  await runTrip(page, seen, fixture(SEATTLE_WENATCHEE)); // saved without a heatmap: the server answers 503
  await expect(page.getByText("Weather map unavailable")).toBeVisible();
  await expect(page.getByText(/Open-Meteo is limiting our requests right now\. Try again in a minute\. The routes above are not affected\./)).toBeVisible();
  await expect(cards(page)).toHaveCount(2);
  await expect(page.getByText("Recommended: Route A")).toBeVisible();
  await mapSettled(page);
  await shot(page, info, "11-heatmap-error");
  await expect(page.getByRole("button", { name: "Retry" })).toBeVisible();
  expect(seen.errors).toEqual([]);
});

test("slider keys and touch", async ({ page }, info) => {
  const seen = await setup(page);
  await runTrip(page, seen, fixture(DENVER_CASPER));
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
