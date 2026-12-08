import type { ExpressionSpecification } from "maplibre-gl";
import type { LevelKey } from "./api";

import { LEVELS } from "./levels.ts";

export { LEVELS };

export const LEVEL = Object.fromEntries(LEVELS.map((l) => [l.key, l])) as Record<LevelKey, (typeof LEVELS)[number]>;

/** MapLibre expression: colour from a feature's `level` property. */
export const LEVEL_COLOR_EXPRESSION = [
  "match",
  ["get", "level"],
  ...LEVELS.flatMap((l) => [l.key, l.color]),
  "#888888",
] as unknown as ExpressionSpecification;
