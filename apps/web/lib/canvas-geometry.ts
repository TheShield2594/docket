/** Where things on a canvas are drawn. No DOM: how wide text is comes in from outside. */
import type { CanvasItem } from "@platform/team/canvas";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface Point {
  x: number;
  y: number;
}
export type Measure = (text: string) => number;

export const LINE = 20;
export const PAD = 10;
export const CARD = { w: 240, h: 76 };
export const DEFAULT_SIZE = { box: { w: 160, h: 80 }, ellipse: { w: 160, h: 100 }, text: { w: 240, h: LINE }, sticky: { w: 160, h: 160 }, frame: { w: 480, h: 320 } } as const;

/** Breaks text into lines no wider than `width`, splitting a word only when it has a line to itself. */
export function wrap(text: string, width: number, measure: Measure): string[] {
  const out: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/(?<=\s)/)) {
      if (measure((line + word).trimEnd()) <= width) {
        line += word;
        continue;
      }
      if (line) out.push(line.trimEnd());
      line = word;
      while (measure(line.trimEnd()) > width && line.trimEnd().length > 1) {
        let n = 1;
        while (n < line.length && measure(line.slice(0, n + 1)) <= width) n++;
        out.push(line.slice(0, n));
        line = line.slice(n);
      }
    }
    out.push(line.trimEnd());
  }
  return out;
}

/** The lines of a shape's text. An ellipse has less room than its box. */
export const linesOf = (i: CanvasItem, measure: Measure): string[] => (i.text ? wrap(i.text, Math.max(20, i.type === "ellipse" ? i.w * 0.72 - 4 : i.type === "text" ? i.w : i.w - 2 * PAD), measure) : []);

/** The space an item takes up. Boxes grow to fit their words. */
export function boundsOf(i: CanvasItem, measure: Measure): Rect {
  const { x, y } = i;
  if (i.type === "card") return { x, y, ...CARD };
  if (i.type === "arrow") return { x: Math.min(x, x + i.w), y: Math.min(y, y + i.h), w: Math.abs(i.w), h: Math.abs(i.h) };
  if (i.type === "draw") {
    let [w, h] = [1, 1];
    for (let n = 0; n + 1 < i.points.length; n += 2) {
      w = Math.max(w, i.points[n]!);
      h = Math.max(h, i.points[n + 1]!);
    }
    return { x, y, w, h };
  }
  if (i.type === "frame" || i.type === "image") return { x, y, w: i.w, h: i.h };
  const tall = linesOf(i, measure).length * LINE;
  if (i.type === "text") return { x, y, w: i.w, h: Math.max(LINE, tall) };
  return { x, y, w: i.w, h: Math.max(i.h, i.type === "ellipse" ? tall / 0.7 : tall + 2 * PAD) };
}

const middle = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

/** Where a line from the middle of something towards `to` leaves it. */
export function edge(r: Rect, to: Point, round: boolean): Point {
  const c = middle(r);
  const [dx, dy] = [to.x - c.x, to.y - c.y];
  if (!dx && !dy) return c;
  const [a, b] = [r.w / 2 + 6, r.h / 2 + 6];
  const t = round ? 1 / Math.hypot(dx / a, dy / b) : Math.min(dx ? a / Math.abs(dx) : Infinity, dy ? b / Math.abs(dy) : Infinity);
  // Inside it: the arrow points at the middle.
  return t >= 1 ? c : { x: c.x + dx * t, y: c.y + dy * t };
}

/** An arrow with its ends where the things they're attached to are now. */
export function attach(arrow: CanvasItem, find: (id: string) => CanvasItem | undefined, measure: Measure): CanvasItem {
  const at = (id: string | null) => {
    const i = id && id !== arrow.id ? find(id) : undefined;
    if (!i || i.type === "arrow") return null;
    const r = boundsOf(i, measure);
    // Words on their own rarely fill the width they may use.
    if (i.type === "text") r.w = Math.max(10, ...linesOf(i, measure).map(measure));
    return { r, round: i.type === "ellipse" };
  };
  const [from, to] = [at(arrow.from), at(arrow.to)];
  if (!from && !to) return arrow;
  const start = { x: arrow.x, y: arrow.y };
  const end = { x: arrow.x + arrow.w, y: arrow.y + arrow.h };
  const a = from ? edge(from.r, to ? middle(to.r) : end, from.round) : start;
  const b = to ? edge(to.r, from ? middle(from.r) : start, to.round) : end;
  return { ...arrow, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
}

export function around(rects: Rect[], margin = 0): Rect | null {
  if (!rects.length) return null;
  const x = Math.min(...rects.map((r) => r.x)) - margin;
  const y = Math.min(...rects.map((r) => r.y)) - margin;
  return { x, y, w: Math.max(...rects.map((r) => r.x + r.w)) + margin - x, h: Math.max(...rects.map((r) => r.y + r.h)) + margin - y };
}
export const overlaps = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Drops the points of a freehand line that don't change its shape (Ramer–Douglas–Peucker). */
export function simplify(points: Point[], slack = 0.8): Point[] {
  if (points.length < 3) return points;
  const keep = new Set([0, points.length - 1]);
  const todo: [number, number][] = [[0, points.length - 1]];
  while (todo.length) {
    const [s, e] = todo.pop()!;
    const [a, b] = [points[s]!, points[e]!];
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    let [far, at] = [slack, -1];
    for (let i = s + 1; i < e; i++) {
      const p = points[i]!;
      const d = len ? Math.abs((b.x - a.x) * (a.y - p.y) - (a.x - p.x) * (b.y - a.y)) / len : Math.hypot(p.x - a.x, p.y - a.y);
      if (d > far) [far, at] = [d, i];
    }
    if (at > 0) {
      keep.add(at);
      todo.push([s, at], [at, e]);
    }
  }
  return points.filter((_, i) => keep.has(i));
}

const holds = (outer: Rect, inner: Rect): boolean => inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;
/** What a box dragged across the board takes in. A frame only when all of it is inside, so things in one can be chosen by themselves. */
export const caught = (i: CanvasItem, area: Rect, measure: Measure): boolean => (i.type === "frame" ? holds(area, boundsOf(i, measure)) : overlaps(boundsOf(i, measure), area));

/** The frame something is in, or null: the smallest one its middle is over. A frame can be in one that's bigger. */
export function frameOf(item: CanvasItem, items: readonly CanvasItem[], measure: Measure): CanvasItem | null {
  const m = middle(boundsOf(item, measure));
  const size = item.type === "frame" ? item.w * item.h : -1;
  let found: CanvasItem | null = null;
  for (const f of items) {
    if (f.type !== "frame" || f.id === item.id || f.w * f.h <= size) continue;
    if (m.x < f.x || m.y < f.y || m.x > f.x + f.w || m.y > f.y + f.h) continue;
    if (!found || f.w * f.h < found.w * found.h) found = f;
  }
  return found;
}

/** These, and everything grouped with any of them. */
export function withGroups(ids: readonly string[], items: readonly CanvasItem[]): string[] {
  const has = new Set(ids);
  const groups = new Set(items.flatMap((i) => (i.group && has.has(i.id) ? [i.group] : [])));
  for (const i of items) if (i.group && groups.has(i.group)) has.add(i.id);
  return [...has];
}

/** What moves when these are moved: not the locked ones, but everything in a frame that moves, locked or not, and arrows between things that do. `items` are as they're drawn. */
export function moversOf(ids: readonly string[], items: readonly CanvasItem[], measure: Measure): string[] {
  const chosen = new Set(ids);
  const moving = new Set(items.flatMap((i) => (chosen.has(i.id) && !i.locked ? [i.id] : [])));
  const inside = new Map<string, string[]>();
  for (const i of items) {
    const f = frameOf(i, items, measure);
    if (f) inside.set(f.id, [...(inside.get(f.id) ?? []), i.id]);
  }
  const todo = [...moving];
  const take = (id: string) => {
    if (!moving.has(id)) moving.add(id), todo.push(id);
  };
  while (todo.length)
    for (const id of inside.get(todo.pop()!) ?? []) {
      take(id);
      // What it's grouped with keeps its place beside it, in the frame or not.
      const { group } = items.find((i) => i.id === id)!;
      if (group) for (const i of items) if (i.group === group && !i.locked) take(i.id);
    }
  // One that only happens to lie in the frame stays attached to what's outside it.
  const by = new Map(items.map((i) => [i.id, i]));
  for (const id of moving) {
    const i = by.get(id)!;
    if (i.type === "arrow" && !chosen.has(id) && [i.from, i.to].some((e) => e && by.has(e) && !moving.has(e))) moving.delete(id);
  }
  return [...moving];
}

/** A line shown while something is lined up with something else. */
export interface Guide {
  axis: "x" | "y";
  at: number;
  from: number;
  to: number;
}
const side = (r: Rect, axis: "x" | "y"): [number, number, number] => (axis === "x" ? [r.x, r.x + r.w / 2, r.x + r.w] : [r.y, r.y + r.h / 2, r.y + r.h]);

/**
 * How much further to move something so that it lines up: its edges and middle with those of what's near, or else its corner with the
 * grid. With `end`, only its right and bottom edges are being dragged.
 */
export function snap(moving: Rect, still: readonly Rect[], o: { slack: number; guides: boolean; grid: number | null; end?: boolean }): { x: number; y: number; guides: Guide[] } {
  const by = { x: 0, y: 0 };
  const lined = { x: false, y: false };
  for (const axis of ["x", "y"] as const) {
    const mine = o.end ? [side(moving, axis)[2]] : side(moving, axis);
    let best = Infinity;
    if (o.guides) for (const r of still) for (const to of side(r, axis)) for (const at of mine) if (Math.abs(to - at) <= o.slack && Math.abs(to - at) < Math.abs(best)) best = to - at;
    if (best !== Infinity) [by[axis], lined[axis]] = [best, true];
    else if (o.grid) by[axis] = Math.round(mine[0]! / o.grid) * o.grid - mine[0]!;
  }
  const now = o.end ? { ...moving, w: moving.w + by.x, h: moving.h + by.y } : { ...moving, x: moving.x + by.x, y: moving.y + by.y };
  const guides: Guide[] = [];
  for (const axis of ["x", "y"] as const) {
    if (!lined[axis]) continue;
    const across = axis === "x" ? "y" : "x";
    for (const at of new Set(o.end ? [side(now, axis)[2]] : side(now, axis))) {
      const on = still.filter((r) => side(r, axis).some((v) => Math.abs(v - at) < 0.01));
      if (on.length) guides.push({ axis, at, from: Math.min(...[now, ...on].map((r) => side(r, across)[0])), to: Math.max(...[now, ...on].map((r) => side(r, across)[2])) });
    }
  }
  return { ...by, guides };
}

/** A new size for something whose corner has been dragged. Pictures keep their shape unless `free`. */
export function resized(i: CanvasItem, by: Point, free = false): { w: number; h: number } {
  // Something smaller already can stay as small as it is.
  const least = Math.min(i.type === "frame" ? 80 : 40, i.w, i.type === "image" || i.type === "frame" ? i.h : Infinity);
  if (i.type === "image" && !free) {
    // By whichever way it was dragged further, for its shape.
    const k = Math.max(least / Math.min(i.w, i.h), Math.abs(by.x) / i.w > Math.abs(by.y) / i.h ? (i.w + by.x) / i.w : (i.h + by.y) / i.h);
    return { w: i.w * k, h: i.h * k };
  }
  return { w: Math.max(least, i.w + by.x), h: Math.max(i.type === "frame" || i.type === "image" ? least : Math.min(LINE, i.h), i.h + by.y) };
}

/** How big a picture is on the board at first: its own size, unless that's a lot. */
export function pictureSize(w: number, h: number, most = 480): { w: number; h: number } {
  const k = Math.min(1, most / Math.max(w, h, 1));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** How an arrow gets from one end to the other: as SVG, with where its middle is and the point each end comes from, for its heads. */
export function arrowPath(i: Pick<CanvasItem, "x" | "y" | "w" | "h" | "route">): { d: string; middle: Point; intoEnd: Point; intoStart: Point } {
  const [a, b] = [{ x: i.x, y: i.y }, { x: i.x + i.w, y: i.y + i.h }];
  const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const flat = Math.abs(i.w) >= Math.abs(i.h);
  // Both leave and arrive along the longer way.
  const [p, q] = flat ? [{ x: mid.x, y: a.y }, { x: mid.x, y: b.y }] : [{ x: a.x, y: mid.y }, { x: b.x, y: mid.y }];
  if (i.route === "elbow" && i.w && i.h) return { d: `M${a.x},${a.y}L${p.x},${p.y}L${q.x},${q.y}L${b.x},${b.y}`, middle: mid, intoEnd: q, intoStart: p };
  if (i.route === "curve" && i.w && i.h) return { d: `M${a.x},${a.y}C${p.x},${p.y} ${q.x},${q.y} ${b.x},${b.y}`, middle: mid, intoEnd: q, intoStart: p };
  return { d: `M${a.x},${a.y}L${b.x},${b.y}`, middle: mid, intoEnd: a, intoStart: b };
}
