/**
 * The heatmap field: weather values interpolated between the server's grid points onto a small
 * canvas laid out in Web Mercator, so MapLibre can stretch it over the map without distortion.
 *
 * Once per trip, `buildField` finds each pixel's 4 nearest points and inverse-distance weights.
 * Each frame, `drawFrame` blends the two surrounding hours, applies the weights, scores risk
 * and writes colours. Nothing here touches the network or React.
 */
import { LEVELS } from "../levels.ts";
import { riskScore, type Thresholds } from "./risk.ts";

export type HeatmapData = {
  analysisId: string;
  hours: number; // the last hour offset; values run from 0 to `hours`
  points: [number, number][]; // [lon, lat]
  spacingMiles: number;
  scale: { wind: number; rain: number; snow: number };
  wind: (number | null)[][]; // [hour][point], scaled integers
  rain: (number | null)[][];
  snow: (number | null)[][];
  thresholds: Thresholds;
};

export type Corners = [[number, number], [number, number], [number, number], [number, number]];

export type Field = {
  width: number;
  height: number;
  /** Top-left, top-right, bottom-right, bottom-left [lon, lat], as MapLibre's canvas source wants. */
  coordinates: Corners;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** For each pixel inside the band: its index, 4 neighbour point indices and weights, and edge fade. */
  pixels: Uint32Array;
  nbr: Uint32Array;
  wts: Float32Array;
  fade: Float32Array;
};

const LONG_SIDE = 320;
const EARTH_MILES = 24_901.46;
const SHADES = 32;

// Web Mercator, normalised to 0..1 like MapLibre's MercatorCoordinate.
export const mercX = (lon: number) => (lon + 180) / 360;
export const mercY = (lat: number) => {
  const s = Math.sin((lat * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
};
export const lonOf = (x: number) => x * 360 - 180;
export const latOf = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
const mercPerMile = (lat: number) => 1 / (EARTH_MILES * Math.cos((lat * Math.PI) / 180));

/** Pixel position (not rounded) of a [lon, lat] on the field's canvas. */
export function pixelOf(f: Field, lon: number, lat: number) {
  return { x: ((mercX(lon) - f.x0) / (f.x1 - f.x0)) * f.width, y: ((mercY(lat) - f.y0) / (f.y1 - f.y0)) * f.height };
}

/** The 4 nearest points to a Mercator position and their inverse-distance-squared weights. */
function nearest4(xs: Float64Array, ys: Float64Array, x: number, y: number) {
  const idx = [0, 0, 0, 0];
  const d2 = [Infinity, Infinity, Infinity, Infinity];
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i] - x, dy = ys[i] - y;
    const d = dx * dx + dy * dy;
    if (d >= d2[3]) continue;
    let k = 3;
    while (k > 0 && d2[k - 1] > d) {
      d2[k] = d2[k - 1];
      idx[k] = idx[k - 1];
      k--;
    }
    d2[k] = d;
    idx[k] = i;
  }
  const w = [0, 0, 0, 0];
  if (d2[0] < 1e-18) w[0] = 1; // on a point: exactly its value
  else {
    let sum = 0;
    for (let k = 0; k < 4; k++) if (d2[k] < Infinity) sum += w[k] = 1 / d2[k];
    for (let k = 0; k < 4; k++) w[k] /= sum;
  }
  return { idx, w, nearest: Math.sqrt(d2[0]) };
}

export function buildField(data: Pick<HeatmapData, "points" | "spacingMiles">, longSide = LONG_SIDE): Field {
  const n = data.points.length;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, sumLat = 0;
  data.points.forEach(([lon, lat], i) => {
    xs[i] = mercX(lon);
    ys[i] = mercY(lat);
    minX = Math.min(minX, xs[i]); maxX = Math.max(maxX, xs[i]);
    minY = Math.min(minY, ys[i]); maxY = Math.max(maxY, ys[i]);
    sumLat += lat;
  });
  const pad = 1.3 * data.spacingMiles * mercPerMile(sumLat / n);
  const x0 = minX - pad, x1 = maxX + pad, y0 = minY - pad, y1 = maxY + pad;
  const wide = x1 - x0 >= y1 - y0;
  const width = wide ? longSide : Math.max(2, Math.round((longSide * (x1 - x0)) / (y1 - y0)));
  const height = wide ? Math.max(2, Math.round((longSide * (y1 - y0)) / (x1 - x0))) : longSide;

  const pixels: number[] = [], nbr: number[] = [], wts: number[] = [], fade: number[] = [];
  for (let py = 0; py < height; py++) {
    const y = y0 + ((py + 0.5) / height) * (y1 - y0);
    // The grid spacing is in miles, so its Mercator size grows towards the poles.
    const s = data.spacingMiles * mercPerMile(latOf(y));
    const fadeStart = 0.75 * s, fadeEnd = 1.25 * s;
    for (let px = 0; px < width; px++) {
      const x = x0 + ((px + 0.5) / width) * (x1 - x0);
      const { idx, w, nearest } = nearest4(xs, ys, x, y);
      if (nearest >= fadeEnd) continue; // outside the band
      pixels.push(py * width + px);
      nbr.push(...idx);
      wts.push(...w);
      const t = Math.min(1, Math.max(0, (fadeEnd - nearest) / (fadeEnd - fadeStart)));
      fade.push(t * t * (3 - 2 * t)); // smoothstep: soft band edges
    }
  }
  return {
    width, height, x0, y0, x1, y1,
    coordinates: [[lonOf(x0), latOf(y0)], [lonOf(x1), latOf(y0)], [lonOf(x1), latOf(y1)], [lonOf(x0), latOf(y1)]],
    pixels: Uint32Array.from(pixels), nbr: Uint32Array.from(nbr), wts: Float32Array.from(wts), fade: Float32Array.from(fade),
  };
}

/** Each point's values at a fractional hour, blending the two surrounding hours. NaN if missing. */
export function valuesAt(data: HeatmapData, hour: number, out = { wind: new Float64Array(data.points.length), rain: new Float64Array(data.points.length), snow: new Float64Array(data.points.length) }) {
  const h = Math.min(Math.max(hour, 0), data.hours);
  const h0 = Math.floor(h), h1 = Math.min(h0 + 1, data.hours), f = h - h0;
  for (const key of ["wind", "rain", "snow"] as const) {
    const a = data[key][h0], b = data[key][h1], scale = data.scale[key], dst = out[key];
    for (let i = 0; i < dst.length; i++) {
      const va = a[i], vb = b[i];
      dst[i] = va === null || vb === null ? NaN : (va + (vb - va) * f) / scale;
    }
  }
  return out;
}

/** Interpolated values at any [lon, lat], with the same weights a pixel there would use. */
export function sampleAt(data: HeatmapData, hour: number, lon: number, lat: number) {
  const n = data.points.length;
  const xs = new Float64Array(n), ys = new Float64Array(n);
  data.points.forEach(([plon, plat], i) => { xs[i] = mercX(plon); ys[i] = mercY(plat); });
  const { idx, w } = nearest4(xs, ys, mercX(lon), mercY(lat));
  const v = valuesAt(data, hour);
  const at = (arr: Float64Array) => idx.reduce((s, j, k) => s + (w[k] ? w[k] * arr[j] : 0), 0);
  return { wind: at(v.wind), rain: at(v.rain), snow: at(v.snow) };
}

function rgb(hex: string) {
  const v = parseInt(hex.slice(1), 16);
  return [(v >> 16) & 255, (v >> 8) & 255, v & 255];
}

/**
 * Colour lookup: 32 shades per level. Within a level the colour moves gently from pale to the
 * level's legend colour, so a calm trip still shows a moving field; between levels the hue
 * changes, so level changes stay clear and match the legend.
 */
export function makeLut() {
  const lut = new Uint8ClampedArray(LEVELS.length * SHADES * 4);
  LEVELS.forEach((level, li) => {
    const [r, g, b] = rgb(level.color);
    for (let s = 0; s < SHADES; s++) {
      const t = s / (SHADES - 1);
      const mix = li === 0 ? 0.3 + 0.7 * t : 0.82 + 0.18 * t; // share of the legend colour, rest white
      // Higher levels are more opaque, so Severe reads as red over the pale base map, not pink.
      const alpha = [0.3 + 0.25 * t, 0.5 + 0.12 * t, 0.6 + 0.12 * t, 0.75 + 0.1 * t, 0.82 + 0.1 * t][li];
      const o = (li * SHADES + s) * 4;
      lut[o] = 255 + (r - 255) * mix;
      lut[o + 1] = 255 + (g - 255) * mix;
      lut[o + 2] = 255 + (b - 255) * mix;
      lut[o + 3] = alpha * 255;
    }
  });
  return lut;
}

export type Scratch = ReturnType<typeof valuesAt>;

/** Writes one frame into `image` (RGBA, width * height * 4). Pixels outside the band are never touched. */
export function drawFrame(field: Field, data: HeatmapData, hour: number, image: Uint8ClampedArray, lut: Uint8ClampedArray, scratch?: Scratch) {
  const v = valuesAt(data, hour, scratch);
  const { wind, rain, snow } = v;
  const { pixels, nbr, wts, fade } = field;
  const t = data.thresholds;
  const maxIndex = lut.length / 4 - 1;
  for (let k = 0; k < pixels.length; k++) {
    const o = k * 4;
    let w = 0, r = 0, s = 0;
    for (let j = 0; j < 4; j++) {
      const weight = wts[o + j];
      if (weight === 0) continue;
      const p = nbr[o + j];
      w += weight * wind[p];
      r += weight * rain[p];
      s += weight * snow[p];
    }
    const score = riskScore(w, r, s, t);
    const dst = pixels[k] * 4;
    if (Number.isNaN(score)) {
      image[dst + 3] = 0;
      continue;
    }
    const li = Math.min(maxIndex, Math.floor(score * SHADES)) * 4;
    image[dst] = lut[li];
    image[dst + 1] = lut[li + 1];
    image[dst + 2] = lut[li + 2];
    image[dst + 3] = lut[li + 3] * fade[k];
  }
  return v;
}
