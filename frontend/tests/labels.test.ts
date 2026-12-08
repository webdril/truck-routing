// Unit tests for route label placement. Run with `npm test`.
import assert from "node:assert/strict";
import { test } from "node:test";
import { boxFor, lineMeetsBox, placeLabels, type Pt } from "../src/labels.ts";

const line = (a: Pt, b: Pt, n = 40): Pt[] => Array.from({ length: n + 1 }, (_, i) => ({ x: a.x + ((b.x - a.x) * i) / n, y: a.y + ((b.y - a.y) * i) / n }));
const AREA = { left: 0, top: 0, right: 800, bottom: 500 };

test("a box that a line crosses is detected, one beside it is not", () => {
  const l = line({ x: 0, y: 100 }, { x: 400, y: 100 });
  assert.ok(lineMeetsBox(l, { x: 50, y: 90, w: 40, h: 20 }));
  assert.ok(lineMeetsBox([{ x: 0, y: 0 }, { x: 100, y: 100 }], { x: 40, y: 40, w: 20, h: 20 })); // passes through, no vertex inside
  assert.ok(!lineMeetsBox(l, { x: 50, y: 110, w: 40, h: 20 }));
});

test("the label sits beside its anchor, not on it", () => {
  for (const side of ["bottom", "top", "left", "right"] as const) {
    const b = boxFor({ x: 100, y: 100 }, 60, 20, side);
    assert.ok(!(100 >= b.x && 100 <= b.x + b.w && 100 >= b.y && 100 <= b.y + b.h), side);
  }
});

test("three labels on three parallel routes neither overlap nor cover a route", () => {
  const lines = [100, 200, 300].map((y) => line({ x: 50, y }, { x: 750, y }));
  const labels = lines.map((l, i) => ({ id: "ABC"[i], w: 110, h: 20, candidates: l.slice(10, 30) }));
  const placed = placeLabels(labels, lines, AREA);
  assert.equal(placed.length, 3);
  for (const p of placed) {
    assert.ok(p.clean, `${p.id} found a clean spot`);
    for (const l of lines) assert.ok(!lineMeetsBox(l, p.box, 0));
  }
  for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) {
    const a = placed[i].box, b = placed[j].box;
    assert.ok(!(a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h), `${placed[i].id} and ${placed[j].id} overlap`);
  }
});

test("labels stay inside the visible area, above the slider", () => {
  const l = line({ x: 50, y: 480 }, { x: 750, y: 300 });
  const [p] = placeLabels([{ id: "A", w: 110, h: 34, candidates: l }], [l], { ...AREA, bottom: 420 });
  assert.ok(p.clean && p.box.y + p.box.h <= 420 && p.box.y >= 0);
});

test("when nothing is clean, the least bad spot is still returned", () => {
  const l = line({ x: 0, y: 10 }, { x: 40, y: 10 });
  const [p] = placeLabels([{ id: "A", w: 500, h: 400, candidates: l }], [l], { left: 0, top: 0, right: 100, bottom: 100 });
  assert.ok(p && !p.clean);
});
