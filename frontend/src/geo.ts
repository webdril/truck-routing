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

/**
 * Where to put each route's label: in the middle 60% of the route, far from the other routes
 * (so it is clear which line it names) and from labels already placed (so they do not collide).
 */
export function labelPoints(routes: Route[]): Coord[] {
  const [[w, s], [e, n]] = bounds(routes);
  const c0 = Math.cos((((s + n) / 2) * Math.PI) / 180);
  const minApart = 0.3 * Math.hypot((e - w) * c0, n - s); // a third of the view between labels
  const d2 = (a: Coord, b: Coord) => {
    const c = Math.cos((a[1] * Math.PI) / 180);
    return ((a[0] - b[0]) * c) ** 2 + (a[1] - b[1]) ** 2;
  };
  const chosen: Coord[] = [];
  return routes.map((r) => {
    const others = routes.filter((o) => o !== r);
    const total = r.vertexMiles[r.vertexMiles.length - 1];
    const step = Math.max(1, Math.floor(r.geometry.length / 150));
    let best: Coord = r.geometry[Math.floor(r.geometry.length / 2)];
    let bestScore: [number, number] = [-Infinity, -Infinity];
    for (let i = 0; i < r.geometry.length; i += step) {
      const m = r.vertexMiles[i];
      if (m < 0.2 * total || m > 0.8 * total) continue;
      const p = r.geometry[i];
      let gap = Infinity;
      for (const o of others) {
        const ostep = Math.max(1, Math.floor(o.geometry.length / 300));
        for (let j = 0; j < o.geometry.length; j += ostep) gap = Math.min(gap, d2(p, o.geometry[j]));
      }
      const apart = Math.min(Infinity, ...chosen.map((q) => Math.sqrt(d2(p, q))));
      // First keep labels apart, then prefer places away from other routes (or the middle, if alone).
      const score: [number, number] = [Math.min(apart, minApart), gap === Infinity ? -Math.abs(m - total / 2) : gap];
      if (score[0] > bestScore[0] || (score[0] === bestScore[0] && score[1] > bestScore[1])) {
        bestScore = score;
        best = p;
      }
    }
    chosen.push(best);
    return best;
  });
}
