/**
 * Risk for the heatmap, in the browser. Must match backend/domain/risk.py: both are tested
 * against shared/risk_cases.json. The load rules arrive already applied, as the effective
 * thresholds the server sends for this load.
 */

export type Thresholds = {
  wind: { moderate: number; high: number; severe: number; no_travel: number };
  rain: { moderate: number; high: number; severe: number; no_travel_above: number };
  snow: { moderate: number; high: number; severe: number; no_travel_above: number };
};

export const LEVEL_KEYS = ["low", "moderate", "high", "severe", "noTravel"] as const;

/** How far past the No Travel threshold the colour keeps darkening. */
const TOP_SPAN = { wind: 10, rain: 1, snow: 2 };

/**
 * Level (0 to 4) plus how far through that level the value is (0 to just under 1).
 * Shared endpoints belong to the higher level; rain and snow No Travel is strictly greater.
 */
function bandScore(v: number, moderate: number, high: number, severe: number, noTravel: number, strict: boolean, topSpan: number) {
  const lower = [moderate, high, severe];
  let level = 0;
  for (let i = 0; i < 3; i++) if (v >= lower[i]) level = i + 1;
  if (strict ? v > noTravel : v >= noTravel) level = 4;
  const edges = [0, moderate, high, severe, noTravel, noTravel + topSpan];
  const lo = edges[level];
  // Load rules can make two thresholds equal; use the next one above.
  let next = level + 1;
  while (next < 5 && edges[next] <= lo) next++;
  const frac = (v - lo) / (edges[next] - lo);
  return level + Math.min(0.999, Math.max(0, frac));
}

/** Combined score: the highest of wind, rain and snow. NaN if any value is missing. */
export function riskScore(windMph: number, rainIn: number, snowIn: number, t: Thresholds): number {
  if (Number.isNaN(windMph) || Number.isNaN(rainIn) || Number.isNaN(snowIn)) return NaN;
  const w = t.wind, r = t.rain, s = t.snow;
  return Math.max(
    bandScore(windMph, w.moderate, w.high, w.severe, w.no_travel, false, TOP_SPAN.wind),
    bandScore(rainIn, r.moderate, r.high, r.severe, r.no_travel_above, true, TOP_SPAN.rain),
    bandScore(snowIn, s.moderate, s.high, s.severe, s.no_travel_above, true, TOP_SPAN.snow),
  );
}

export function levelOf(score: number) {
  return LEVEL_KEYS[Math.floor(score)];
}
