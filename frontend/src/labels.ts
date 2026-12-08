/**
 * Route label placement in screen pixels. MapLibre's own collision handling hides a label when
 * it has no room; we would rather move it. For each route we try points along its middle and
 * eight sides of each point, and keep a box that stays in the visible area, misses the other
 * labels and crosses no route line. Pure: no MapLibre, no DOM.
 */

export type Pt = { x: number; y: number };
export type Box = { x: number; y: number; w: number; h: number };
export type Area = { left: number; top: number; right: number; bottom: number };
export type LabelInput = { id: string; w: number; h: number; candidates: Pt[] };
export type Placement = { id: string; anchor: Pt; box: Box; side: Side; clean: boolean };

export type Side = "bottom" | "top" | "left" | "right" | "bottom-left" | "bottom-right" | "top-left" | "top-right";
/** MapLibre's text-anchor names the side of the label that touches the point. */
const SIDES: Side[] = ["bottom", "top", "left", "right", "bottom-left", "bottom-right", "top-left", "top-right"];
const GAP = 7; // pixels between the anchor point and the label

export function boxFor(p: Pt, w: number, h: number, side: Side): Box {
  const cx = p.x - w / 2, cy = p.y - h / 2;
  switch (side) {
    case "bottom": return { x: cx, y: p.y - GAP - h, w, h };
    case "top": return { x: cx, y: p.y + GAP, w, h };
    case "left": return { x: p.x + GAP, y: cy, w, h };
    case "right": return { x: p.x - GAP - w, y: cy, w, h };
    case "bottom-left": return { x: p.x + GAP * 0.7, y: p.y - GAP * 0.7 - h, w, h };
    case "bottom-right": return { x: p.x - GAP * 0.7 - w, y: p.y - GAP * 0.7 - h, w, h };
    case "top-left": return { x: p.x + GAP * 0.7, y: p.y + GAP * 0.7, w, h };
    case "top-right": return { x: p.x - GAP * 0.7 - w, y: p.y + GAP * 0.7, w, h };
  }
}

const inside = (p: Pt, b: Box) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h;
const boxesMeet = (a: Box, b: Box, pad = 4) =>
  a.x - pad < b.x + b.w && b.x - pad < a.x + a.w && a.y - pad < b.y + b.h && b.y - pad < a.y + a.h;

/** Liang–Barsky: does the segment p–q touch the box? Exact at edges and corners. */
function segmentMeetsBox(p: Pt, q: Pt, b: Box) {
  const dx = q.x - p.x, dy = q.y - p.y;
  let t0 = 0, t1 = 1;
  const edges: [number, number][] = [[-dx, p.x - b.x], [dx, b.x + b.w - p.x], [-dy, p.y - b.y], [dy, b.y + b.h - p.y]];
  for (const [pk, qk] of edges) {
    if (pk === 0) {
      if (qk < 0) return false;
      continue;
    }
    const t = qk / pk;
    if (pk < 0) t0 = Math.max(t0, t);
    else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/** Does the polyline enter the box (grown by `pad`)? */
export function lineMeetsBox(line: Pt[], box: Box, pad = 4) {
  const b = { x: box.x - pad, y: box.y - pad, w: box.w + 2 * pad, h: box.h + 2 * pad };
  if (line.length === 1) return inside(line[0], b);
  for (let i = 1; i < line.length; i++) if (segmentMeetsBox(line[i - 1], line[i], b)) return true;
  return false;
}

function distanceToLines(p: Pt, lines: Pt[][]) {
  let best = Infinity;
  for (const line of lines) for (const q of line) best = Math.min(best, (p.x - q.x) ** 2 + (p.y - q.y) ** 2);
  return Math.sqrt(best);
}

/**
 * Places labels in order (put the most important first). `lines` are every route on screen.
 * A placement is `clean` when it met every rule; otherwise it is the least bad spot found.
 */
export function placeLabels(labels: LabelInput[], lines: Pt[][], area: Area, obstacles: Box[] = []): Placement[] {
  const placed: Placement[] = [];
  for (const [i, label] of labels.entries()) {
    const otherLines = lines.filter((_, j) => j !== i);
    let best: (Placement & { cost: number; score: number }) | null = null;
    for (const p of label.candidates) {
      const away = distanceToLines(p, otherLines); // prefer spots where this route stands apart
      for (const side of SIDES) {
        const box = boxFor(p, label.w, label.h, side);
        const off = box.x < area.left || box.y < area.top || box.x + box.w > area.right || box.y + box.h > area.bottom;
        const hitsLabel = placed.some((q) => boxesMeet(q.box, box)) || obstacles.some((o) => boxesMeet(o, box, 0));
        const hitsLine = lines.some((line) => lineMeetsBox(line, box));
        const cost = (off ? 4 : 0) + (hitsLabel ? 2 : 0) + (hitsLine ? 1 : 0);
        const score = Math.min(away, 200) - SIDES.indexOf(side) * 0.5;
        if (!best || cost < best.cost || (cost === best.cost && score > best.score)) {
          best = { id: label.id, anchor: p, box, side, clean: cost === 0, cost, score };
        }
      }
    }
    if (best) placed.push({ id: best.id, anchor: best.anchor, box: best.box, side: best.side, clean: best.clean });
  }
  return placed;
}
