/**
 * What's on a canvas: a Yjs map of items, one small map each, so two people
 * can move the same shape's corner and change its words at once. Shared by the
 * server and the browser. A card holds only the kind and ID of what it shows,
 * never its title: that's looked up for whoever is reading.
 *
 * What an item looks like is optional. One that doesn't say looks as it did
 * before there was a choice, so older canvases stay as they were.
 */
import * as Y from "yjs";
import { kindLabel } from "./model";
import { mentionToken } from "./text/index";

export const CANVAS_FIELD = "items";
export const CANVAS_LIMITS = { items: 2000, points: 4000, text: 5000, bytes: 8_000_000, image: 20_000_000, images: 500 } as const;
export const SHAPES = ["box", "ellipse", "text", "arrow", "draw", "card", "sticky", "frame", "image"] as const;
export type Shape = (typeof SHAPES)[number];
export const SHAPE_LABEL: Record<Shape, string> = { box: "Box", ellipse: "Ellipse", text: "Text", arrow: "Arrow", draw: "Drawing", card: "Card", sticky: "Sticky note", frame: "Frame", image: "Image" };

/** Each colour as a line, a quiet fill, a sticky note, and words on a sticky note. By name, so they can change with the theme. */
export const TINTS = {
  grey: { line: "#8b8e8a", soft: "#2b2d2c", note: "#d5d6d2", deep: "#4a4d4a" },
  white: { line: "#ecece8", soft: "#3d403e", note: "#f6f6f3", deep: "#1a1b1b" },
  red: { line: "#e5766c", soft: "#43211e", note: "#f3b5ae", deep: "#8a1c12" },
  orange: { line: "#e39a52", soft: "#3f2a14", note: "#f5cb9e", deep: "#7c3f00" },
  yellow: { line: "#d9bf4e", soft: "#393212", note: "#f4e38f", deep: "#5e4b00" },
  green: { line: "#7cc48f", soft: "#1b3623", note: "#b9e3c3", deep: "#14592a" },
  blue: { line: "#7fb3e8", soft: "#1b3147", note: "#b5d5f5", deep: "#0f4478" },
  purple: { line: "#b9a4f0", soft: "#2f2648", note: "#d6caf8", deep: "#4c2f96" },
} as const;
export type Tint = keyof typeof TINTS;
export const TINT_LABEL: Record<Tint, string> = { grey: "Grey", white: "White", red: "Red", orange: "Orange", yellow: "Yellow", green: "Green", blue: "Blue", purple: "Purple" };
export const DASHES = ["solid", "dashed", "dotted"] as const;
export type Dash = (typeof DASHES)[number];
/** How an arrow gets there. */
export const ROUTES = ["straight", "elbow", "curve"] as const;
export type Route = (typeof ROUTES)[number];
/** Which ends of it have a head. */
export const HEADS = ["end", "both", "none"] as const;
export type Heads = (typeof HEADS)[number];
export const STROKES = [1, 1.5, 3, 6] as const;

/** How something looks. Null is however things of its type look by themselves. */
export interface Look {
  /** "none" lets what's behind show through. */
  fill: Tint | "none" | null;
  stroke: Tint | "none" | null;
  ink: Tint | null;
  strokeWidth: number | null;
  dash: Dash | null;
  /** From 0.1 to 1. */
  opacity: number | null;
  route: Route | null;
  heads: Heads | null;
}
const LOOKS: Record<keyof Look, readonly Shape[]> = {
  fill: ["box", "ellipse", "sticky", "frame"],
  stroke: ["box", "ellipse", "arrow", "draw", "frame"],
  ink: ["box", "ellipse", "text", "sticky", "arrow", "frame"],
  strokeWidth: ["box", "ellipse", "arrow", "draw", "frame"],
  dash: ["box", "ellipse", "arrow", "draw", "frame"],
  opacity: SHAPES,
  route: ["arrow"],
  heads: ["arrow"],
};
/** Whether something of this type can look different in this way. */
export const hasLook = (type: Shape, look: keyof Look): boolean => LOOKS[look].includes(type);
export const LOOK_KEYS = Object.keys(LOOKS) as (keyof Look)[];

export interface CanvasItem extends Look {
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
  /** For cards: what it shows. For images, `ref` is the image's ID. */
  kind: string;
  ref: string;
  /** Things with the same one are chosen and moved together. */
  group: string | null;
  /** Can't be moved, changed or deleted on the board until it's unlocked. */
  locked: boolean;
  /** Not drawn, but still in the list. Not a way to keep something from anyone. */
  hidden: boolean;
}
/** Starts an item off, with nothing said about how it looks. */
export const PLAIN = { text: "", points: [] as number[], from: null, to: null, kind: "", ref: "", group: null, locked: false, hidden: false, fill: null, stroke: null, ink: null, strokeWidth: null, dash: null, opacity: null, route: null, heads: null } as const satisfies Partial<CanvasItem>;
export type NewItem = { type: Shape } & Partial<Omit<CanvasItem, "id" | "type">>;

type Items = Y.Map<Y.Map<unknown>>;
export const itemsOf = (doc: Y.Doc): Items => doc.getMap(CANVAS_FIELD);

const FAR = 1_000_000;
const num = (v: unknown, or = 0): number => (typeof v === "number" && Number.isFinite(v) ? Math.max(-FAR, Math.min(FAR, v)) : or);
const str = (v: unknown): string | null => (typeof v === "string" && v.length <= 64 ? v : null);

const oneOf = <T extends string>(all: readonly T[], v: unknown): T | null => all.find((x) => x === v) ?? null;
const between = (v: unknown, least: number, most: number): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.max(least, Math.min(most, v)) : null);
const TINT_NAMES = Object.keys(TINTS) as Tint[];
export const imageId = /^img_[A-Za-z0-9]{1,60}$/;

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
  if (type === "image" && !imageId.test(ref)) return null;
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
    group: str(m.get("group")),
    locked: m.get("locked") === true,
    hidden: m.get("hidden") === true,
    fill: oneOf([...TINT_NAMES, "none"], m.get("fill")),
    stroke: oneOf([...TINT_NAMES, "none"], m.get("stroke")),
    ink: oneOf(TINT_NAMES, m.get("ink")),
    strokeWidth: between(m.get("strokeWidth"), 0.5, 12),
    dash: oneOf(DASHES, m.get("dash")),
    opacity: between(m.get("opacity"), 0.1, 1),
    route: oneOf(ROUTES, m.get("route")),
    heads: oneOf(HEADS, m.get("heads")),
  };
}

/** Everything on it, back to front. Frames are behind everything that could be in them. */
export function readItems(doc: Y.Doc): CanvasItem[] {
  const out: CanvasItem[] = [];
  for (const [id, m] of itemsOf(doc)) {
    if (out.length >= CANVAS_LIMITS.items) break;
    const item = read(id, m);
    if (item) out.push(item);
  }
  return out.sort((a, b) => Number(b.type === "frame") - Number(a.type === "frame") || a.z - b.z || (a.id < b.id ? -1 : 1));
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

const topOf = (doc: Y.Doc): number => readItems(doc).reduce((z, i) => Math.max(z, i.z), 0);
function put(doc: Y.Doc, id: string, z: number, { text, ...item }: NewItem): void {
  const m = new Y.Map<unknown>();
  for (const [k, v] of Object.entries({ z, ...item })) if (v !== undefined && v !== null && v !== false) m.set(k, v);
  if (item.type !== "card") m.set("text", new Y.Text(text ?? ""));
  itemsOf(doc).set(id, m);
}
export const addItem = (doc: Y.Doc, id: string, item: NewItem): void => doc.transact(() => put(doc, id, topOf(doc) + 1, item), LOCAL);
/** Adds several at once, each in front of the one before, as one step to undo. */
export const addItems = (doc: Y.Doc, items: readonly (NewItem & { id: string })[]): void =>
  doc.transact(() => {
    const top = topOf(doc);
    items.forEach(({ id, ...item }, n) => put(doc, id, top + 1 + n, item));
  }, LOCAL);

export type ItemChange = Partial<Pick<CanvasItem, "x" | "y" | "w" | "h" | "z" | "from" | "to" | "group" | "locked" | "hidden"> & Look>;
/** Null, or false, is the same as not saying. */
export function changeItem(doc: Y.Doc, id: string, change: ItemChange): void {
  const m = itemsOf(doc).get(id);
  if (!m) return;
  doc.transact(() => {
    for (const [k, v] of Object.entries(change)) {
      if (v === undefined || (m.get(k) ?? null) === (v || v === 0 ? v : null)) continue;
      if (v === null || v === false) m.delete(k);
      else m.set(k, v);
    }
  }, LOCAL);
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
