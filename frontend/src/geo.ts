import type { LevelKey, Route } from "./api";

type Coord = [number, number];

/** Position at `miles` along the drawn line, using the server's mile mark for each vertex. */
function pointAt(route: Route, miles: number): Coord {
  const vm = route.vertexMiles;
  const g = route.geometry;
  if (miles <= vm[0]) return g[0];
  if (miles >= vm[vm.length - 1]) return g[g.length - 1];
  let lo = 0;
  let hi = vm.length - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (vm[mid] <= miles) lo = mid;
    else hi = mid;
  }
  const span = vm[hi] - vm[lo];
  const f = span ? (miles - vm[lo]) / span : 0;
  return [g[lo][0] + (g[hi][0] - g[lo][0]) * f, g[lo][1] + (g[hi][1] - g[lo][1]) * f];
}

function slice(route: Route, from: number, to: number): Coord[] {
  const inner = route.geometry.filter((_, i) => route.vertexMiles[i] > from && route.vertexMiles[i] < to);
  return [pointAt(route, from), ...inner, pointAt(route, to)];
}

/** The route split into the stretches each checkpoint represents, with neighbours of the same level merged. */
export function riskSegments(route: Route): { level: LevelKey; coords: Coord[] }[] {
  const out: { level: LevelKey; from: number; to: number }[] = [];
  for (const cp of route.checkpoints) {
    if (cp.endMiles <= cp.startMiles) continue;
    const last = out[out.length - 1];
    if (last && last.level === cp.level) last.to = cp.endMiles;
    else out.push({ level: cp.level, from: cp.startMiles, to: cp.endMiles });
  }
  return out.map((s) => ({ level: s.level, coords: slice(route, s.from, s.to) }));
}

export function bounds(routes: Route[]): [Coord, Coord] {
  let w = 180, s = 90, e = -180, n = -90;
  for (const r of routes) {
    for (const [lon, lat] of r.geometry) {
      if (lon < w) w = lon;
      if (lon > e) e = lon;
      if (lat < s) s = lat;
      if (lat > n) n = lat;
    }
  }
  return [[w, s], [e, n]];
}

