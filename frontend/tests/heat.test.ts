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

// A synthetic field: a 5 x 3 grid near Denver, wind = 10 * column + hour, rain = row / 100.
function synthetic(): HeatmapData {
  const points: [number, number][] = [];
  for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) points.push([-105 + c * 0.25, 40 - r * 0.2]);
  const hours = 48;
  const rows = (f: (i: number, h: number) => number) =>
    Array.from({ length: hours + 1 }, (_, h) => points.map((_, i) => Math.round(f(i, h))));
  return {
    analysisId: "x", hours, points, spacingMiles: 13, scale: { wind: 100, rain: 1000, snow: 1000 },
    wind: rows((i, h) => (10 * (i % 5) + h) * 100),
    rain: rows((i) => (Math.floor(i / 5) / 100) * 1000),
    snow: rows(() => 0),
    thresholds: THRESHOLDS["10000"],
  };
}

test("the field at a grid point equals that point's value, blending hours", () => {
  const data = synthetic();
  const [lon, lat] = data.points[7]; // column 2, row 1
  assert.deepEqual(sampleAt(data, 10, lon, lat), { wind: 30, rain: 0.01, snow: 0 });
  const v = sampleAt(data, 10.5, lon, lat);
  assert.ok(Math.abs(v.wind - 30.5) < 1e-5);
  const between = sampleAt(data, 0, (data.points[7][0] + data.points[8][0]) / 2, lat).wind;
  assert.ok(between > 20 && between < 30);
});

test("missing values stay missing", () => {
  const data = synthetic();
  data.wind[3][0] = null;
  assert.ok(Number.isNaN(valuesAt(data, 3).wind[0]));
  assert.ok(Number.isNaN(valuesAt(data, 2.5).wind[0])); // blended with a missing hour
});

test("canvas corners and pixels line up with Web Mercator, as MapLibre stretches them", () => {
  const data = synthetic();
  const f = buildField(data);
  const [tl, tr, br, bl] = f.coordinates;
  assert.deepEqual([tl[1], tr[1]], [tl[1], tl[1]]); // top edge is one latitude
  assert.equal(bl[0], tl[0]);
  assert.ok(tl[1] > bl[1] && tr[0] > tl[0]); // north up, east right
  // Corners map to the canvas corners.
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
});

test("drawn colour at a grid point's pixel comes from that point's value", () => {
  const data = synthetic();
  const f = buildField(data, 400);
  const image = new Uint8ClampedArray(f.width * f.height * 4);
  const lut = makeLut();
  drawFrame(f, data, 20, image, lut);
  const [lon, lat] = data.points[9]; // wind 40 + 20 = 60 mph at hour 20: No Travel
  const { x, y } = pixelOf(f, lon, lat);
  const o = (Math.floor(y) * f.width + Math.floor(x)) * 4;
  const k = Array.from(f.pixels).indexOf(Math.floor(y) * f.width + Math.floor(x));
  assert.ok(k >= 0, "grid point is inside the band");
  // No Travel shades are the darkest colours in the table.
  const noTravel = lut.slice(4 * 32 * 4, 5 * 32 * 4);
  const colour = [image[o], image[o + 1], image[o + 2]];
  let found = false;
  for (let i = 0; i < noTravel.length; i += 4) if (noTravel[i] === colour[0] && noTravel[i + 1] === colour[1] && noTravel[i + 2] === colour[2]) found = true;
  assert.ok(found, `colour ${colour} should be a No Travel shade`);
  // And the calm corner is a Low shade (blue channel highest).
  const c = pixelOf(f, data.points[0][0], data.points[0][1]);
  const o2 = (Math.floor(c.y) * f.width + Math.floor(c.x)) * 4;
  drawFrame(f, data, 0, image, lut);
  assert.ok(image[o2 + 2] > image[o2] && image[o2 + 3] > 0);
});

test("pixels far from every point are outside the band", () => {
  const data = synthetic();
  const f = buildField(data);
  assert.ok(!Array.from(f.pixels).includes(0)); // the padded corner
  assert.ok(f.pixels.length > 0 && f.pixels.length < f.width * f.height);
});
