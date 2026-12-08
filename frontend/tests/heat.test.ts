// Unit tests for the heatmap's pure modules. Run with `npm test` (Node runs TypeScript directly).
import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { buildField, drawFrame, lonOf, latOf, makeLut, mercX, mercY, pixelOf, sampleAt, valuesAt, type HeatmapData } from "../src/heat/field.ts";
import { levelOf, riskScore, type Thresholds } from "../src/heat/risk.ts";

const shared = (name: string) => JSON.parse(fs.readFileSync(new URL(`../../shared/${name}`, import.meta.url), "utf8"));
const CASES: { wind: number; rain: number; snow: number; load: number; level: string }[] = shared("risk_cases.json").cases;
const THRESHOLDS: Record<string, Thresholds> = shared("risk_thresholds.json").byLoad;
const NAMES: Record<string, string> = { low: "low", moderate: "moderate", high: "high", severe: "severe", noTravel: "no_travel" };

test("TypeScript risk matches every shared case", () => {
  for (const c of CASES) {
    const got = NAMES[levelOf(riskScore(c.wind, c.rain, c.snow, THRESHOLDS[String(c.load)]))];
    assert.equal(got, c.level, `wind ${c.wind} rain ${c.rain} snow ${c.snow} load ${c.load}`);
  }
});

test("score shades within a level but never crosses into the next", () => {
  const t = THRESHOLDS["10000"];
  assert.ok(riskScore(5, 0, 0, t) < riskScore(20, 0, 0, t));
  assert.ok(riskScore(24.99, 0, 0, t) < 1);
  assert.equal(Math.floor(riskScore(25, 0, 0, t)), 1);
  assert.ok(Number.isNaN(riskScore(NaN, 0, 0, t)));
});

test("load rule thresholds: 36 mph with a heavy load is Severe, shaded inside Severe", () => {
  const s = riskScore(36, 0, 0, THRESHOLDS["40001"]);
  assert.equal(levelOf(s), "severe");
  assert.ok(s > 3 && s < 3.2);
});

test("Web Mercator round trip", () => {
  for (const [lon, lat] of [[-118.24, 34.05], [-87.63, 41.88], [0, 0]]) {
    assert.ok(Math.abs(lonOf(mercX(lon)) - lon) < 1e-9);
    assert.ok(Math.abs(latOf(mercY(lat)) - lat) < 1e-9);
  }
});

// A synthetic field: a 5 x 3 lattice near Denver, wind = 10 * column + hour, rain = row / 100,
// with one route along the middle row.
const LINE: [number, number][][] = [[[-105.1, 39.8], [-103.9, 39.8]]];
function synthetic(): HeatmapData {
  const points: [number, number][] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) points.push([-105 + c * 0.25, 39.6 + r * 0.2]);
  const hours = 48;
  const rows = (f: (i: number, h: number) => number) =>
    Array.from({ length: hours + 1 }, (_, h) => points.map((_, i) => Math.round(f(i, h))));
  return {
    analysisId: "x", hours, points, spacingMiles: 13, bandMiles: 40,
    lattice: { count: 15, south: 39.6, west: -105, dLat: 0.2, dLon: 0.25 },
    scale: { wind: 100, rain: 1000, snow: 1000 },
    wind: rows((i, h) => (10 * (i % 5) + h) * 100),
    rain: rows((i) => (Math.floor(i / 5) / 100) * 1000),
    snow: rows(() => 0),
    thresholds: THRESHOLDS["10000"],
  };
}

/** Wind at every band pixel, as drawn: the same weights drawFrame uses. */
function pixelWinds(data: HeatmapData, field: ReturnType<typeof buildField>, hour: number) {
  const v = valuesAt(data, hour);
  const out = new Map<number, number>();
  field.pixels.forEach((p, k) => {
    let w = 0;
    for (let j = 0; j < 4; j++) w += field.wts[k * 4 + j] * v.wind[field.nbr[k * 4 + j]];
    out.set(p, w);
  });
  return out;
}

test("the field at a grid point equals that point's value, blending hours", () => {
  const data = synthetic();
  const [lon, lat] = data.points[7]; // column 2, row 1
  const at = sampleAt(data, 10, lon, lat)!;
  assert.ok(Math.abs(at.wind - 30) < 1e-9 && Math.abs(at.rain - 0.01) < 1e-9 && at.snow === 0, JSON.stringify(at));
  assert.ok(Math.abs(sampleAt(data, 10.5, lon, lat)!.wind - 30.5) < 1e-9);
  const between = sampleAt(data, 0, (data.points[7][0] + data.points[8][0]) / 2, lat)!.wind;
  assert.ok(Math.abs(between - 25) < 1e-9); // halfway between 20 and 30
});

test("the field is continuous and never goes beyond the values around it", () => {
  const data = synthetic();
  const f = buildField(data, LINE, 400);
  const winds = pixelWinds(data, f, 0);
  const values = [...winds.values()];
  // Weights are stored as Float32, hence the small tolerance.
  assert.ok(Math.min(...values) >= -1e-4 && Math.max(...values) <= 40 + 1e-4, "no overshoot");
  // Neighbouring pixels differ by little: no rings around points, no steps.
  const cellPx = f.width / ((f.x1 - f.x0) / (0.25 / 360)); // pixels per lattice column
  let worst = 0;
  for (const [p, w] of winds) {
    const right = winds.get(p + 1);
    if (right !== undefined && (p + 1) % f.width !== 0) worst = Math.max(worst, Math.abs(right - w));
  }
  assert.ok(worst <= (10 / cellPx) * 1.6, `largest step ${worst.toFixed(2)} mph between neighbouring pixels`);
});

test("a severe peak at one grid point stays severe there", () => {
  const data = synthetic();
  data.wind[0] = data.wind[0].map((v, i) => (i === 7 ? 5000 : 1000)); // 50 mph at one point, 10 elsewhere
  const f = buildField(data, LINE, 400);
  const [lon, lat] = data.points[7];
  const { x, y } = pixelOf(f, lon, lat);
  const nearest = Math.floor(y) * f.width + Math.floor(x);
  const w = pixelWinds(data, f, 0).get(nearest)!;
  assert.ok(w >= 45, `pixel on the peak has ${w.toFixed(1)} mph`); // Severe starts at 45 for this load
  assert.equal(levelOf(riskScore(sampleAt(data, 0, lon, lat)!.wind, 0, 0, data.thresholds)), "severe");
});

test("the band has one even edge: the fade depends only on distance from the route", () => {
  const data = synthetic();
  const f = buildField(data, LINE, 400);
  // Two pixels the same distance north and south of the straight route fade the same.
  const fadeAt = (lat: number) => {
    const { x, y } = pixelOf(f, -104.5, lat);
    const k = Array.from(f.pixels).indexOf(Math.floor(y) * f.width + Math.floor(x));
    return k < 0 ? 0 : f.fade[k];
  };
  assert.ok(Math.abs(fadeAt(39.8 + 0.4) - fadeAt(39.8 - 0.4)) < 0.08);
  assert.equal(fadeAt(39.8), 1);
});

test("missing values stay missing", () => {
  const data = synthetic();
  data.wind[3][0] = null;
  assert.ok(Number.isNaN(valuesAt(data, 3).wind[0]));
  assert.ok(Number.isNaN(valuesAt(data, 2.5).wind[0])); // blended with a missing hour
});

test("canvas corners and pixels line up with Web Mercator, as MapLibre stretches them", () => {
  const data = synthetic();
  const f = buildField(data, LINE);
  const [tl, tr, br, bl] = f.coordinates;
  assert.equal(tr[1], tl[1]); // top edge is one latitude
  assert.equal(bl[0], tl[0]);
  assert.ok(tl[1] > bl[1] && tr[0] > tl[0]); // north up, east right
  const a = pixelOf(f, tl[0], tl[1]), b = pixelOf(f, br[0], br[1]);
  assert.ok(Math.abs(a.x) < 1e-6 && Math.abs(a.y) < 1e-6);
  assert.ok(Math.abs(b.x - f.width) < 1e-6 && Math.abs(b.y - f.height) < 1e-6);
  // A point's pixel is linear in Mercator between the corners, not linear in latitude.
  const [lon, lat] = data.points[12];
  const p = pixelOf(f, lon, lat);
  const yLinearInLat = ((tl[1] - lat) / (tl[1] - bl[1])) * f.height;
  const yMercator = ((mercY(lat) - mercY(tl[1])) / (mercY(bl[1]) - mercY(tl[1]))) * f.height;
  assert.ok(Math.abs(p.y - yMercator) < 1e-6);
  assert.ok(Math.abs(yLinearInLat - yMercator) > 0.01);
  assert.ok(Math.abs(lonOf(mercX(lon)) - lon) < 1e-9);
});

test("drawn colour at a grid point's pixel comes from that point's value", () => {
  const data = synthetic();
  const f = buildField(data, LINE, 400);
  const image = new Uint8ClampedArray(f.width * f.height * 4);
  const lut = makeLut();
  drawFrame(f, data, 20, image, lut);
  const [lon, lat] = data.points[9]; // wind 40 + 20 = 60 mph at hour 20: No Travel
  const { x, y } = pixelOf(f, lon, lat);
  const o = (Math.floor(y) * f.width + Math.floor(x)) * 4;
  assert.ok(Array.from(f.pixels).includes(Math.floor(y) * f.width + Math.floor(x)), "grid point is inside the band");
  const noTravel = lut.slice(4 * 32 * 4, 5 * 32 * 4);
  const colour = [image[o], image[o + 1], image[o + 2]];
  let found = false;
  for (let i = 0; i < noTravel.length; i += 4) if (noTravel[i] === colour[0] && noTravel[i + 1] === colour[1] && noTravel[i + 2] === colour[2]) found = true;
  assert.ok(found, `colour ${colour} should be a No Travel shade`);
  const c = pixelOf(f, data.points[0][0], data.points[0][1]);
  const o2 = (Math.floor(c.y) * f.width + Math.floor(c.x)) * 4;
  drawFrame(f, data, 0, image, lut);
  assert.ok(image[o2 + 2] > image[o2] && image[o2 + 3] > 0); // the calm corner is a Low (blue) shade
});

test("pixels beyond the band are not drawn", () => {
  const data = synthetic();
  const short: [number, number][][] = [[[-105.1, 39.8], [-105.0, 39.8]]]; // route only at the west end
  const f = buildField(data, short);
  const drawn = (lon: number, lat: number) => {
    const { x, y } = pixelOf(f, lon, lat);
    return Array.from(f.pixels).includes(Math.floor(y) * f.width + Math.floor(x));
  };
  assert.ok(drawn(-105, 39.8)); // on the route
  assert.ok(!drawn(-104.0, 39.8)); // about 53 miles east of it
});

test("level boundaries are softened over about one pixel; every other pixel keeps its exact colour", () => {
  const data = synthetic(); // wind 0, 10, 20, 30, 40 mph across the columns at hour 0: Low, Moderate and High
  const f = buildField(data, LINE, 400);
  const image = new Uint8ClampedArray(f.width * f.height * 4);
  const lut = makeLut();
  drawFrame(f, data, 0, image, lut);
  const palette = new Set<string>();
  for (let i = 0; i < lut.length; i += 4) palette.add(`${lut[i]},${lut[i + 1]},${lut[i + 2]}`);
  const y = Math.floor(pixelOf(f, -104.5, 39.8).y);
  let crossings = 0, blended = 0;
  for (let x = 1; x < f.width - 1; x++) {
    const k = f.slot[y * f.width + x];
    if (k < 0) continue;
    const level = Math.floor(f.scores[k]);
    const levels = [-1, 1].map((dx) => f.slot[y * f.width + x + dx]).filter((m) => m >= 0).map((m) => Math.floor(f.scores[m]));
    const o = (y * f.width + x) * 4;
    const exact = palette.has(`${image[o]},${image[o + 1]},${image[o + 2]}`);
    if (levels.some((l) => l !== level)) {
      if (levels.some((l) => l > level)) crossings++;
    } else {
      // Away from boundaries (within this row and its column neighbours), colours are the legend shades.
      const up = f.slot[(y - 1) * f.width + x], down = f.slot[(y + 1) * f.width + x];
      const flat = [up, down].every((m) => m < 0 || Math.floor(f.scores[m]) === level);
      if (flat) assert.ok(exact, `pixel ${x} away from a boundary changed colour`);
    }
    if (!exact) blended++;
  }
  assert.ok(crossings >= 2, "the row crosses Low to Moderate and Moderate to High");
  assert.ok(blended >= crossings && blended <= 2 * crossings, `${blended} blended pixels for ${crossings} boundaries`);
});
