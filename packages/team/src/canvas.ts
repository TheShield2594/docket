/**
 * What's on a canvas: a Yjs map of items, one small map each, so two people
 * can move the same shape's corner and change its words at once. Shared by the
 * server and the browser. A card holds only the kind and ID of what it shows,
 * never its title: that's looked up for whoever is reading.
 */
import * as Y from "yjs";
import { kindLabel } from "./model";
import { mentionToken } from "./text/index";

export const CANVAS_FIELD = "items";
export const CANVAS_LIMITS = { items: 2000, points: 4000, text: 5000, bytes: 8_000_000 } as const;
export const SHAPES = ["box", "ellipse", "text", "arrow", "draw", "card"] as const;
export type Shape = (typeof SHAPES)[number];
export const SHAPE_LABEL: Record<Shape, string> = { box: "Box", ellipse: "Ellipse", text: "Text", arrow: "Arrow", draw: "Drawing", card: "Card" };

export interface CanvasItem {
  id: string;
  type: Shape;
  x: number;
  y: number;
  /** An arrow ends at x + w, y + h, so for arrows these can be negative. */
  w: number;
  h: number;
  /** Higher is in front. */
  z: number;
  text: string;
  /** For drawings: x, y, x, y… from the item's own corner. */
  points: number[];
  /** For arrows: the items the ends are attached to. */
  from: string | null;
  to: string | null;
  /** For cards: what it shows. */
  kind: string;
  ref: string;
}
export type NewItem = { type: Shape } & Partial<Omit<CanvasItem, "id" | "type">>;

type Items = Y.Map<Y.Map<unknown>>;
export const itemsOf = (doc: Y.Doc): Items => doc.getMap(CANVAS_FIELD);

const FAR = 1_000_000;
const num = (v: unknown, or = 0): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(-FAR, Math.min(FAR, v)) : or);
const str = (v: unknown): string | null => (typeof v === "string" && v.length <= 64 ? v : null);

/** One item, or null if it makes no sense: the document comes from other people's browsers. */
function read(id: string, m: unknown): CanvasItem | null {
  if (!(m instanceof Y.Map)) return null;
  const type = SHAPES.find((s) => s === m.get("type"));
  if (!type) return null;
  const text = m.get("text");
  const points = m.get("points");
  const kind = str(m.get("kind")) ?? "";
  const ref = str(m.get("ref")) ?? "";
  if (type === "card" && !(/^[a-z]{2,16}$/.test(kind) && /^[A-Za-z0-9_]{1,64}$/.test(ref))) return null;
  const size = type === "arrow" ? num : (v: unknown) => Math.max(1, num(v, 1));
  return {
    id,
    type,
    x: num(m.get("x")),
    y: num(m.get("y")),
    w: size(m.get("w")),
    h: size(m.get("h")),
    z: num(m.get("z")),
    text: text instanceof Y.Text ? text.toString().slice(0, CANVAS_LIMITS.text) : "",
    points: Array.isArray(points) ? points.slice(0, CANVAS_LIMITS.points).map((p) => num(p)) : [],
    from: str(m.get("from")),
    to: str(m.get("to")),
    kind,
    ref,
  };
}

/** Everything on it, back to front. */
export function readItems(doc: Y.Doc): CanvasItem[] {
  const out: CanvasItem[] = [];
  for (const [id, m] of itemsOf(doc)) {
    if (out.length >= CANVAS_LIMITS.items) break;
    const item = read(id, m);
    if (item) out.push(item);
  }
  return out.sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1));
}

/** The order someone would read it in: down the page, then across. */
export const readingOrder = (items: readonly CanvasItem[]): CanvasItem[] => [...items].sort((a, b) => Math.round(a.y / 40) - Math.round(b.y / 40) || a.x - b.x || (a.id < b.id ? -1 : 1));

/** Its words and cards as text, for search, links and people it's read out to. A card says only what kind of thing it is. */
export const canvasText = (items: readonly CanvasItem[]): string =>
  readingOrder(items)
    .map((i) => (i.type === "card" ? mentionToken({ label: kindLabel(i.kind), kind: i.kind, id: i.ref }) : i.text.trim()))
    .filter(Boolean)
    .join("\n");

/** Changes made with this origin can be undone. */
export const LOCAL = "local";

export function addItem(doc: Y.Doc, id: string, { text, ...item }: NewItem): void {
  doc.transact(() => {
    const m = new Y.Map<unknown>();
    const top = Math.max(0, ...readItems(doc).map((i) => i.z));
    for (const [k, v] of Object.entries({ z: top + 1, ...item })) if (v !== undefined && v !== null) m.set(k, v);
    if (item.type !== "card") m.set("text", new Y.Text(text ?? ""));
    itemsOf(doc).set(id, m);
  }, LOCAL);
}

export function changeItem(doc: Y.Doc, id: string, change: Partial<Pick<CanvasItem, "x" | "y" | "w" | "h" | "z" | "from" | "to">>): void {
  const m = itemsOf(doc).get(id);
  if (m) doc.transact(() => Object.entries(change).forEach(([k, v]) => v !== undefined && m.get(k) !== v && m.set(k, v)), LOCAL);
}

export const removeItems = (doc: Y.Doc, ids: Iterable<string>): void => doc.transact(() => [...ids].forEach((id) => itemsOf(doc).delete(id)), LOCAL);

/** Changes only the part that's different, so what someone else is typing in it stays. */
export function setItemText(doc: Y.Doc, id: string, value: string): void {
  const t = itemsOf(doc).get(id)?.get("text");
  if (!(t instanceof Y.Text)) return;
  const was = t.toString();
  const now = value.slice(0, CANVAS_LIMITS.text);
  const least = Math.min(was.length, now.length);
  let start = 0;
  while (start < least && was[start] === now[start]) start++;
  let end = 0;
  while (end < least - start && was[was.length - 1 - end] === now[now.length - 1 - end]) end++;
  if (was === now) return;
  doc.transact(() => {
    t.delete(start, was.length - start - end);
    t.insert(start, now.slice(start, now.length - end));
  }, LOCAL);
}
