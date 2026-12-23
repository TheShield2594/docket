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
export const DEFAULT_SIZE = { box: { w: 160, h: 80 }, ellipse: { w: 160, h: 100 }, text: { w: 240, h: LINE } } as const;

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
