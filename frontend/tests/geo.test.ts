// Unit tests for when the other routes' checkpoints are drawn. Run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { otherCheckpointsMinZoom } from "../src/geo.ts";

test("at 25 and 50 miles the other routes' checkpoints are always drawn", () => {
  for (const lat of [25, 40, 48]) {
    assert.equal(otherCheckpointsMinZoom(25, lat), 0);
    assert.equal(otherCheckpointsMinZoom(50, lat), 0);
  }
});

test("at 10 miles they appear once dots are 8 px apart", () => {
  const z = otherCheckpointsMinZoom(10, 38);
  // Metres per pixel at that zoom, times 8 px, equals the 10-mile spacing.
  const metresPerPx = (40_075_016.686 * Math.cos((38 * Math.PI) / 180)) / (512 * 2 ** z);
  assert.ok(Math.abs(metresPerPx * 8 - 16_093.44) < 1e-6);
  assert.ok(z > 4 && z < 6); // hidden at the cross-country view, shown on regional ones
});
