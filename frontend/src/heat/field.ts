/**
 * The heatmap field: weather values interpolated over the server's regular lat/lon lattice onto
 * a small canvas laid out in Web Mercator, so MapLibre can stretch it over the map without
 * distortion.
 *
 * Once per trip, `buildField` finds each pixel's lattice cell and blends its 4 corners bilinearly:
 * the field is continuous, passes exactly through every grid point and never goes beyond its
 * corner values, so a peak is neither flattened nor exaggerated. The band fades
 * out by distance from the routes, which gives one even edge. Each frame, `drawFrame` blends the
 * two surrounding hours, applies the weights, scores risk and writes colours. Nothing here
 * touches the network or React.
 */
import { LEVELS } from "../levels.ts";
import { riskScore, type Thresholds } from "./risk.ts";

/** The `count` points sit at (south + row * dLat, west + col * dLon). */
export type Lattice = { count: number; south: number; west: number; dLat: number; dLon: number };

export type HeatmapData = {
  analysisId: string;
  hours: number; // the last hour offset; values run from 0 to `hours`
  points: [number, number][]; // [lon, lat]
  spacingMiles: number;
  bandMiles: number;
  lattice: Lattice;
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
  /** For each canvas pixel, its index in `pixels`, or -1 outside the band. */
  slot: Int32Array;
  /** Risk score of each band pixel in the last frame drawn. */
  scores: Float32Array;
};

export const LONG_SIDE = 480; // canvas pixels on the long side: 1.5x the first version; 560+ broke 8 ms per frame on Chicago to LA
const EARTH_MILES = 24_901.46;
const MILES_PER_DEG = 69.05;
const SHADES = 32;
const FADE_MILES = 10; // the band fades out over its last 10 miles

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

const smooth = (t: number) => t * t * (3 - 2 * t);

type Cell = { idx: number[]; w: number[] };

/** Index of each lattice node by (row, col). */
function latticeIndex(data: Pick<HeatmapData, "points" | "lattice">) {
  const { count, south, west, dLat, dLon } = data.lattice;
  const index = new Map<number, number>();
  for (let i = 0; i < count; i++) {
    const [lon, lat] = data.points[i];
    index.set(Math.round((lat - south) / dLat) * 100_000 + Math.round((lon - west) / dLon), i);
  }
  return index;
}

/** The lattice cell around [lon, lat]: its corner nodes and bilinear weights, summing
 * to 1 over the corners that exist. Null outside the lattice. Exactly 1 on a node. */
function cellAt(data: Pick<HeatmapData, "lattice">, index: Map<number, number>, lon: number, lat: number): Cell | null {
  const { south, west, dLat, dLon } = data.lattice;
  const fr = (lat - south) / dLat, fc = (lon - west) / dLon;
  const r0 = Math.floor(fr), c0 = Math.floor(fc);
  const ty = fr - r0, tx = fc - c0;
  const corners: [number, number, number][] = [[r0, c0, (1 - ty) * (1 - tx)], [r0, c0 + 1, (1 - ty) * tx], [r0 + 1, c0, ty * (1 - tx)], [r0 + 1, c0 + 1, ty * tx]];
  const idx = [0, 0, 0, 0], w = [0, 0, 0, 0];
  let sum = 0;
  corners.forEach(([r, c, weight], k) => {
    const i = index.get(r * 100_000 + c);
    if (i === undefined || weight === 0) return;
    idx[k] = i;
    w[k] = weight;
    sum += weight;
  });
  if (sum < 1e-9) return null;
  for (let k = 0; k < 4; k++) w[k] /= sum;
  return { idx, w };
}

/** Miles from [lon, lat] to the nearest route, or Infinity beyond `limit`. */
function routeDistance(lines: [number, number][][], limit: number) {
  const cell = limit / MILES_PER_DEG; // bucket size in degrees of latitude
  const buckets = new Map<string, [number, number][]>();
  for (const line of lines) {
    for (let i = 0; i < line.length; i++) {
      const a = line[i], b = line[Math.min(i + 1, line.length - 1)];
      const miles = Math.hypot((b[0] - a[0]) * MILES_PER_DEG * Math.cos((a[1] * Math.PI) / 180), (b[1] - a[1]) * MILES_PER_DEG);
      const n = Math.max(1, Math.ceil(miles / 2)); // a point every 2 miles
      for (let j = 0; j < n; j++) {
        const p: [number, number] = [a[0] + ((b[0] - a[0]) * j) / n, a[1] + ((b[1] - a[1]) * j) / n];
        const key = `${Math.floor(p[1] / cell)},${Math.floor(p[0] / cell)}`;
        const bucket = buckets.get(key);
        if (bucket) bucket.push(p);
        else buckets.set(key, [p]);
      }
    }
  }
  return (lon: number, lat: number) => {
    const c = Math.cos((lat * Math.PI) / 180);
    const reach = Math.ceil(1 / Math.max(0.2, c));
    const bi = Math.floor(lat / cell), bj = Math.floor(lon / cell);
    let best = Infinity;
    for (let di = -1; di <= 1; di++) {
      for (let dj = -reach; dj <= reach; dj++) {
        for (const [plon, plat] of buckets.get(`${bi + di},${bj + dj}`) ?? []) {
          const d = Math.hypot((plon - lon) * MILES_PER_DEG * c, (plat - lat) * MILES_PER_DEG);
          if (d < best) best = d;
        }
      }
    }
    return best <= limit ? best : Infinity;
  };
}

/** `lines` are the routes ([lon, lat]); the band fades out towards `bandMiles` from them. */
export function buildField(data: Pick<HeatmapData, "points" | "spacingMiles" | "bandMiles" | "lattice">, lines: [number, number][][], longSide = LONG_SIDE): Field {
  const nodes = data.points.slice(0, data.lattice.count);
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, sumLat = 0;
  for (const [lon, lat] of nodes) {
    const x = mercX(lon), y = mercY(lat);
    minX = Math.min(minX, x); maxX = Math.max(maxX, x);
    minY = Math.min(minY, y); maxY = Math.max(maxY, y);
    sumLat += lat;
  }
  const pad = 0.5 * data.spacingMiles * mercPerMile(sumLat / nodes.length);
  const x0 = minX - pad, x1 = maxX + pad, y0 = minY - pad, y1 = maxY + pad;
  const wide = x1 - x0 >= y1 - y0;
  const width = wide ? longSide : Math.max(2, Math.round((longSide * (x1 - x0)) / (y1 - y0)));
  const height = wide ? Math.max(2, Math.round((longSide * (y1 - y0)) / (x1 - x0))) : longSide;

  const index = latticeIndex(data);
  const distance = routeDistance(lines, data.bandMiles);
  const fadeStart = data.bandMiles - FADE_MILES;
  const pixels: number[] = [], nbr: number[] = [], wts: number[] = [], fade: number[] = [];
  for (let py = 0; py < height; py++) {
    const lat = latOf(y0 + ((py + 0.5) / height) * (y1 - y0));
    for (let px = 0; px < width; px++) {
      const lon = lonOf(x0 + ((px + 0.5) / width) * (x1 - x0));
      const d = distance(lon, lat);
      if (d === Infinity) continue; // outside the band
      const cell = cellAt(data, index, lon, lat);
      if (!cell) continue;
      pixels.push(py * width + px);
      nbr.push(...cell.idx);
      wts.push(...cell.w);
      fade.push(d <= fadeStart ? 1 : smooth(1 - (d - fadeStart) / FADE_MILES));
    }
  }
  return {
    width, height, x0, y0, x1, y1,
    coordinates: [[lonOf(x0), latOf(y0)], [lonOf(x1), latOf(y0)], [lonOf(x1), latOf(y1)], [lonOf(x0), latOf(y1)]],
    pixels: Uint32Array.from(pixels), nbr: Uint32Array.from(nbr), wts: Float32Array.from(wts), fade: Float32Array.from(fade),
    slot: slotsFor(pixels, width * height),
    scores: new Float32Array(pixels.length),
  };
}

function slotsFor(pixels: number[], size: number) {
  const slot = new Int32Array(size).fill(-1);
  pixels.forEach((p, k) => (slot[p] = k));
  return slot;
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

/** Interpolated values at any [lon, lat], with the same weights a pixel there would use. Null outside the lattice. */
export function sampleAt(data: HeatmapData, hour: number, lon: number, lat: number) {
  const cell = cellAt(data, latticeIndex(data), lon, lat);
  if (!cell) return null;
  const v = valuesAt(data, hour);
  const at = (arr: Float64Array) => cell.idx.reduce((sum, j, k) => sum + (cell.w[k] ? cell.w[k] * arr[j] : 0), 0);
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

/**
 * Writes one frame into `image` (RGBA, width * height * 4). Pixels outside the band are never touched.
 * A second pass softens level boundaries over about one pixel: only pixels within half a pixel
 * of a level change are blended towards the neighbouring level's colour, by how close the score is
 * to the boundary. Values, levels and the colours inside each level are unchanged.
 */
export function drawFrame(field: Field, data: HeatmapData, hour: number, image: Uint8ClampedArray, lut: Uint8ClampedArray, scratch?: Scratch) {
  const v = valuesAt(data, hour, scratch);
  const { wind, rain, snow } = v;
  const { pixels, nbr, wts, fade, slot, scores, width } = field;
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
    scores[k] = score;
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

  const last = slot.length;
  for (let k = 0; k < pixels.length; k++) {
    const s = scores[k];
    if (Number.isNaN(s)) continue;
    const level = Math.floor(s);
    const p = pixels[k];
    const x = p % width;
    let other = -1, gradient = 0;
    // Neighbours left, right, up and down.
    for (let n = 0; n < 4; n++) {
      const q = n === 0 ? (x > 0 ? p - 1 : -1) : n === 1 ? (x < width - 1 ? p + 1 : -1) : n === 2 ? p - width : p + width;
      if (q < 0 || q >= last) continue;
      const m = slot[q];
      if (m < 0) continue;
      const sn = scores[m];
      if (Number.isNaN(sn)) continue;
      const d = Math.abs(sn - s);
      if (d > gradient) gradient = d;
      const ln = Math.floor(sn);
      if (ln !== level && (other < 0 || Math.abs(ln - level) < Math.abs(other - level))) other = ln;
    }
    if (other < 0) continue;
    const boundary = other > level ? level + 1 : level; // the score where this pixel's level ends
    const distance = Math.abs(s - boundary) / gradient; // in pixels
    if (distance >= 0.5) continue;
    const f = 0.5 - distance; // share of the other level's colour: 0.5 on the boundary
    const own = Math.min(maxIndex, Math.floor(s * SHADES)) * 4;
    const near = (other > level ? other * SHADES : other * SHADES + SHADES - 1) * 4; // the other level's shade at the boundary
    const dst = p * 4;
    image[dst] = lut[own] + (lut[near] - lut[own]) * f;
    image[dst + 1] = lut[own + 1] + (lut[near + 1] - lut[own + 1]) * f;
    image[dst + 2] = lut[own + 2] + (lut[near + 2] - lut[own + 2]) * f;
    image[dst + 3] = (lut[own + 3] + (lut[near + 3] - lut[own + 3]) * f) * fade[k];
  }
  return v;
}
