"use client";

import { addItem, addItems, changeItem, PLAIN, removeItems, setItemText, type CanvasItem, type ItemChange } from "@platform/team/canvas";
import { CANVAS_TEMPLATES, templateItems, type TemplateName } from "@platform/team/canvas-templates";
import { kindLabel } from "@platform/team/model";
import { useEffect, useMemo, useRef, useState, type DragEvent as ReactDragEvent, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type * as Y from "yjs";
import Link from "@/components/link";
import type { Refs } from "@/components/refs";
import { around, arrowPath, attach, boundsOf, CARD, caught, DEFAULT_SIZE, LINE, linesOf, moversOf, overlaps, resized, simplify, snap, withGroups, wrap, type Guide, type Point, type Rect } from "@/lib/canvas-geometry";
import type { DocSync } from "@/lib/doc-sync";
import { addFile } from "./add-files";
import type { Peer } from "./canvas";
import { Drawn, measure } from "./drawing";
import { Looks } from "./looks";
import { CardPicker, SharedText } from "./parts";

type Tool = "select" | "hand" | "box" | "ellipse" | "text" | "sticky" | "frame" | "arrow" | "draw";
const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: "select", label: "Select", key: "v" },
  { tool: "hand", label: "Move around", key: "h" },
  { tool: "box", label: "Box", key: "r" },
  { tool: "ellipse", label: "Ellipse", key: "o" },
  { tool: "text", label: "Text", key: "t" },
  { tool: "sticky", label: "Sticky note", key: "s" },
  { tool: "arrow", label: "Arrow", key: "a" },
  { tool: "draw", label: "Draw", key: "d" },
  { tool: "frame", label: "Frame", key: "f" },
];

/** What the pointer is doing. Nothing is written to the document until it's let go. */
type Drag =
  | { type: "pan"; from: Point; view: View }
  | { type: "move"; ids: string[]; /** The ones that were taken hold of, not what moves with them. */ held: string[]; from: Point; by: Point; guides: Guide[] }
  | { type: "marquee"; from: Point; to: Point; had: string[] }
  | { type: "size"; id: string; from: Point; by: Point; free: boolean; guides: Guide[] }
  | { type: "end"; id: string; end: "from" | "to"; at: Point }
  | { type: "new"; shape: "box" | "ellipse" | "text" | "sticky" | "frame" | "arrow"; from: Point; to: Point }
  | { type: "draw"; points: Point[] };
interface View {
  x: number;
  y: number;
  k: number;
}
/** How near something has to be, on screen, to line up with something else, and how far apart the grid is, on the board. */
const SLACK = 6;
const GRID = 20;
/** Only for whoever's looking: how they like to work isn't part of the canvas. */
const SNAP_KEY = "canvas-snap";
const clampZoom = (k: number) => Math.max(0.1, Math.min(4, k));
const rectOf = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

interface Props {
  canvasId: string;
  sync: DocSync;
  undo: Y.UndoManager;
  items: CanvasItem[];
  refs: Refs;
  peers: Peer[];
  canEdit: boolean;
  /** Everything that's drawn, for exporting. */
  layer: RefObject<SVGGElement | null>;
  hidden: boolean;
  title: string;
}

export function Board({ canvasId, sync, undo, items, refs, peers, canEdit, layer, hidden, title }: Props) {
  const { doc, awareness } = sync;
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [open, setOpen] = useState<"card" | "template" | null>(null);
  const [looking, setLooking] = useState(false);
  const [snaps, setSnaps] = useState({ guides: true, grid: false });
  const [adding, setAdding] = useState<{ busy: number; errors: string[] }>({ busy: 0, errors: [] });
  const files = useRef<HTMLInputElement>(null);
  useEffect(() => {
    try {
      const was = JSON.parse(localStorage.getItem(SNAP_KEY) ?? "{}") as Record<string, unknown>;
      setSnaps((s) => ({ guides: typeof was.guides === "boolean" ? was.guides : s.guides, grid: typeof was.grid === "boolean" ? was.grid : s.grid }));
    } catch {
      // Nothing kept, or nowhere to keep it.
    }
  }, []);
  const snapTo = (change: Partial<typeof snaps>) => {
    const next = { ...snaps, ...change };
    setSnaps(next);
    try {
      localStorage.setItem(SNAP_KEY, JSON.stringify(next));
    } catch {
      // It lasts until the page is left.
    }
  };

  /** Everything as it looks this moment: with what's being dragged where it's been dragged to, and arrows following. */
  const { shown, byId } = useMemo(() => {
    const raw = new Map(items.map((i) => [i.id, i]));
    const moving = new Set(drag?.type === "move" ? drag.ids : []);
    const base = items.map((i): CanvasItem => {
      if (drag?.type === "move" && moving.has(i.id)) {
        if (i.type !== "arrow") return { ...i, x: i.x + drag.by.x, y: i.y + drag.by.y };
        // An arrow that's dragged away lets go of what isn't coming with it.
        const now = attach(i, (id) => raw.get(id), measure);
        return { ...now, x: now.x + drag.by.x, y: now.y + drag.by.y, from: i.from && moving.has(i.from) ? i.from : null, to: i.to && moving.has(i.to) ? i.to : null };
      }
      if (drag?.type === "size" && drag.id === i.id) return { ...i, ...resized(i, drag.by, drag.free) };
      if (drag?.type === "end" && drag.id === i.id) {
        const now = attach(i, (id) => raw.get(id), measure);
        const [s, e] = [{ x: now.x, y: now.y }, { x: now.x + now.w, y: now.y + now.h }];
        const [a, b] = drag.end === "from" ? [drag.at, e] : [s, drag.at];
        return { ...i, x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y, [drag.end]: null };
      }
      return i;
    });
    const byId = new Map(base.map((i) => [i.id, i]));
    const shown = base.map((i) => (i.type === "arrow" ? attach(i, (id) => byId.get(id), measure) : i));
    for (const i of shown) byId.set(i.id, i);
    return { shown: shown.filter((i) => !i.hidden), byId };
  }, [items, drag]);

  const chosen = selected.flatMap((id) => {
    const i = byId.get(id);
    return i && !i.hidden ? [i] : [];
  });
  /** The ones that aren't locked. */
  const loose = chosen.filter((i) => !i.locked);
  const away = items.filter((i) => i.hidden).length;
  const choose = (ids: string[]) => setSelected(withGroups(ids, items));
  const only = chosen.length === 1 ? chosen[0]! : null;
  const place = (e: { clientX: number; clientY: number }): Point => {
    const r = root.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k };
  };
  /** The front-most thing there that an arrow can be attached to. */
  const under = (p: Point, not?: string) => shown.filter((i) => !["arrow", "draw", "frame"].includes(i.type) && i.id !== not && overlaps(boundsOf(i, measure), { x: p.x, y: p.y, w: 0.1, h: 0.1 })).at(-1);

  function zoom(to: number, at?: Point) {
    const r = root.current!.getBoundingClientRect();
    const c = at ?? { x: r.width / 2, y: r.height / 2 };
    setView((v) => {
      const k = clampZoom(v.k * to);
      return { k, x: c.x - ((c.x - v.x) * k) / v.k, y: c.y - ((c.y - v.y) * k) / v.k };
    });
  }
  function fit() {
    const r = root.current!.getBoundingClientRect();
    const all = around(shown.map((i) => boundsOf(i, measure)), 40);
    if (!all || !r.width) return setView({ x: 40, y: 40, k: 1 });
    const k = clampZoom(Math.min(1, r.width / all.w, r.height / all.h));
    setView({ k, x: (r.width - all.w * k) / 2 - all.x * k, y: (r.height - all.h * k) / 2 - all.y * k });
  }
  const fitted = useRef(false);
  useEffect(() => {
    if (fitted.current || hidden) return;
    fitted.current = true;
    fit();
  });

  // Where this person is, for the others.
  useEffect(() => awareness.setLocalStateField("selected", selected), [awareness, selected]);
  const point = (at: Point | null) => awareness.setLocalStateField("cursor", at && { x: Math.round(at.x), y: Math.round(at.y) });

  const add = (item: Parameters<typeof addItem>[2]) => {
    const id = crypto.randomUUID();
    undo.stopCapturing();
    addItem(doc, id, item);
    setSelected([id]);
    return id;
  };
  function remove(ids: string[]) {
    if (!ids.length) return;
    undo.stopCapturing();
    doc.transact(() => {
      // Arrows left pointing at nothing stay where they were.
      for (const i of byId.values()) if (i.type === "arrow" && !ids.includes(i.id) && ((i.from && ids.includes(i.from)) || (i.to && ids.includes(i.to)))) changeItem(doc, i.id, { x: i.x, y: i.y, w: i.w, h: i.h, from: i.from && ids.includes(i.from) ? null : i.from, to: i.to && ids.includes(i.to) ? null : i.to });
      removeItems(doc, ids);
    }, "local");
    setSelected([]);
  }
  /** Writes how these look now into the document, as one step to undo. */
  function keep(which: CanvasItem[]) {
    undo.stopCapturing();
    doc.transact(() => {
      for (const { id, type, x, y, w, h, from, to } of which) changeItem(doc, id, type === "arrow" ? { x, y, w, h, from, to } : type === "draw" || type === "card" ? { x, y } : { x, y, w, h });
    }, "local");
  }
  /** Changes several things in one step to undo. */
  function change(which: CanvasItem[], to: ItemChange) {
    undo.stopCapturing();
    doc.transact(() => which.forEach((i) => changeItem(doc, i.id, to)), "local");
  }
  const group = () => loose.length > 1 && change(loose, { group: crypto.randomUUID() });
  const ungroup = () => change(loose, { group: null });
  const lock = () => change(chosen, { locked: !chosen.every((i) => i.locked) });
  /** Everything a change to the chosen ones moves. */
  const movers = () => moversOf(selected, shown, measure);
  /** What something that's being dragged can line up with. */
  const still = (moving: Set<string>): Rect[] => shown.filter((i) => !moving.has(i.id) && i.type !== "arrow" && i.type !== "draw").map((i) => boundsOf(i, measure));
  const lineUp = (r: Rect, moving: Set<string>, free: boolean, end = false) => (free ? { x: 0, y: 0, guides: [] } : snap(r, still(moving), { slack: SLACK / view.k, guides: snaps.guides, grid: snaps.grid ? GRID : null, end }));
  const centre = (): Point => {
    const r = root.current!.getBoundingClientRect();
    return place({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
  };

  /** Puts files on the board: pictures as they are, and a card for anything else. */
  async function addFiles(all: File[], at: Point) {
    if (!canEdit || !all.length) return;
    setAdding((a) => ({ busy: a.busy + all.length, errors: a.busy ? a.errors : [] }));
    let x = at.x;
    for (const f of all) {
      try {
        const made = await addFile(canvasId, f);
        const size = made.type === "card" ? CARD : made;
        add({ ...made, x, y: at.y });
        x += size.w + GRID;
        setAdding((a) => ({ ...a, busy: a.busy - 1 }));
      } catch (e) {
        setAdding((a) => ({ busy: a.busy - 1, errors: [...a.errors, e instanceof Error ? e.message : `“${f.name}” couldn't be added.`] }));
      }
    }
  }
  function onDrop(e: ReactDragEvent) {
    if (!canEdit || !e.dataTransfer.files.length) return;
    e.preventDefault();
    void addFiles([...e.dataTransfer.files], place(e));
  }
  function addTemplate(name: TemplateName) {
    const made = templateItems(name, () => crypto.randomUUID());
    const size = around(made.filter((i) => i.type !== "arrow"))!;
    // Under whatever is there already, or in the middle of an empty board.
    const all = around(shown.map((i) => boundsOf(i, measure)));
    const c = centre();
    const to = all ? { x: all.x, y: all.y + all.h + 80 } : { x: c.x - size.w / 2, y: c.y - size.h / 2 };
    undo.stopCapturing();
    addItems(doc, made.map((i) => ({ ...i, x: i.x + to.x - size.x, y: i.y + to.y - size.y })));
    setSelected([]);
    setOpen(null);
    const r = root.current!.getBoundingClientRect();
    const k = clampZoom(Math.min(1, r.width / (size.w + 120), r.height / (size.h + 160)));
    setView({ k, x: (r.width - size.w * k) / 2 - to.x * k, y: (r.height - size.h * k) / 2 - to.y * k });
    root.current!.focus({ preventScroll: true });
  }

  /** Moves the chosen ones in front of, or behind, everything else, keeping their own order. */
  function restack(way: 1 | -1) {
    const z = items.map((i) => i.z);
    const from = way > 0 ? Math.max(...z) + 1 : Math.min(...z) - loose.length;
    const order = [...loose].sort((a, b) => a.z - b.z);
    undo.stopCapturing();
    doc.transact(() => order.forEach((i, n) => changeItem(doc, i.id, { z: from + n })), "local");
  }
  function edit(i: CanvasItem) {
    if (!canEdit || i.locked || i.type === "card" || i.type === "draw") return;
    setSelected([i.id]);
    setEditing(i.id);
  }
  function stopEditing() {
    const i = editing && byId.get(editing);
    setEditing(null);
    if (i && i.type === "text" && !i.text.trim()) remove([i.id]);
    root.current?.focus({ preventScroll: true });
  }

  function onDown(e: ReactPointerEvent) {
    if (e.button > 1 || (e.target as Element).closest("textarea, .board__about")) return;
    if (editing) stopEditing();
    root.current!.focus({ preventScroll: true });
    root.current!.setPointerCapture(e.pointerId);
    const at = place(e);
    const screen = { x: e.clientX, y: e.clientY };
    const target = e.target as Element;
    const id = target.closest("[data-id]")?.getAttribute("data-id");
    if (e.button === 1 || tool === "hand") return setDrag({ type: "pan", from: screen, view });
    if (tool === "draw") return setDrag({ type: "draw", points: [at] });
    if (tool !== "select") return setDrag({ type: "new", shape: tool, from: at, to: at });
    const handle = target.getAttribute("data-handle");
    if (handle && only) return setDrag(handle === "size" ? { type: "size", id: only.id, from: at, by: { x: 0, y: 0 }, free: false, guides: [] } : { type: "end", id: only.id, end: handle as "from" | "to", at });
    if (id) {
      const both = withGroups([id], items);
      if (e.shiftKey) return setSelected((s) => (s.includes(id) ? s.filter((x) => !both.includes(x)) : [...new Set([...s, ...both])]));
      const now = selected.includes(id) ? selected : both;
      setSelected(now);
      const ids = moversOf(now, shown, measure);
      if (canEdit && ids.length) setDrag({ type: "move", ids, held: now.filter((x) => !byId.get(x)?.locked), from: at, by: { x: 0, y: 0 }, guides: [] });
      return;
    }
    // On a touch screen, dragging the background moves around, as it does everywhere else.
    if (e.pointerType === "touch") {
      setSelected([]);
      return setDrag({ type: "pan", from: screen, view });
    }
    const had = e.shiftKey ? selected : [];
    setSelected(had);
    setDrag({ type: "marquee", from: at, to: at, had });
  }
  function onMove(e: ReactPointerEvent) {
    const at = place(e);
    point(at);
    if (!drag) return;
    switch (drag.type) {
      case "pan":
        return setView({ ...drag.view, x: drag.view.x + e.clientX - drag.from.x, y: drag.view.y + e.clientY - drag.from.y });
      case "move": {
        const by = { x: at.x - drag.from.x, y: at.y - drag.from.y };
        const moving = new Set(drag.ids);
        // As they were before the drag, or an arrow would count where it's been taken.
        const r = around(items.flatMap((i) => (moving.has(i.id) && i.type !== "arrow" ? [boundsOf(i, measure)] : [])));
        const far = Math.hypot(by.x, by.y) * view.k > 2;
        const to = r && far ? lineUp({ ...r, x: r.x + by.x, y: r.y + by.y }, moving, e.altKey) : { x: 0, y: 0, guides: [] };
        return setDrag({ ...drag, by: { x: by.x + to.x, y: by.y + to.y }, guides: to.guides });
      }
      case "size": {
        const i = items.find((x) => x.id === drag.id);
        const by = { x: at.x - drag.from.x, y: at.y - drag.from.y };
        if (!i) return;
        const free = i.type !== "image" || e.shiftKey;
        // A picture that keeps its shape can't be made to line up both ways.
        const to = free ? lineUp({ x: i.x, y: i.y, ...resized(i, by, true) }, new Set([i.id]), e.altKey, true) : { x: 0, y: 0, guides: [] };
        return setDrag({ ...drag, by: { x: by.x + to.x, y: by.y + to.y }, free, guides: to.guides });
      }
      case "end":
        return setDrag({ ...drag, at });
      case "new":
        return setDrag({ ...drag, to: at });
      case "draw":
        return setDrag({ ...drag, points: [...drag.points, at] });
      case "marquee": {
        const area = rectOf(drag.from, at);
        choose([...drag.had, ...shown.filter((i) => !i.locked && caught(i, area, measure)).map((i) => i.id)]);
        return setDrag({ ...drag, to: at });
      }
    }
  }
  function onUp() {
    const d = drag;
    setDrag(null);
    if (!d) return;
    // Someone may have locked it meanwhile.
    if ((d.type === "move" ? d.held : d.type === "size" || d.type === "end" ? [d.id] : []).some((id) => byId.get(id)?.locked)) return;
    if (d.type === "move" && Math.hypot(d.by.x, d.by.y) * view.k > 2) keep(d.ids.flatMap((id) => byId.get(id) ?? []));
    if (d.type === "size" && only) keep([only]);
    if (d.type === "end" && only) keep([{ ...only, [d.end]: under(d.at)?.id ?? null }]);
    if (d.type === "draw" && d.points.length > 1) {
      const line = simplify(d.points).slice(0, 2000);
      const area = around(line.map((p) => ({ ...p, w: 0, h: 0 })))!;
      add({ type: "draw", x: area.x, y: area.y, points: line.flatMap((p) => [Math.round((p.x - area.x) * 10) / 10, Math.round((p.y - area.y) * 10) / 10]) });
    }
    if (d.type === "new") {
      const far = Math.hypot(d.to.x - d.from.x, d.to.y - d.from.y) * view.k > 6;
      setTool("select");
      if (d.shape === "arrow") {
        if (far) add({ type: "arrow", x: d.from.x, y: d.from.y, w: d.to.x - d.from.x, h: d.to.y - d.from.y, from: under(d.from)?.id ?? null, to: under(d.to)?.id ?? null });
        return;
      }
      const size = DEFAULT_SIZE[d.shape];
      const drawn = far ? rectOf(d.from, d.to) : { ...d.from, ...size };
      const to = snaps.grid ? { x: Math.round(drawn.x / GRID) * GRID, y: Math.round(drawn.y / GRID) * GRID } : drawn;
      const r = { ...drawn, ...to };
      setEditing(add({ type: d.shape, x: r.x, y: r.y, w: Math.max(40, r.w), h: d.shape === "text" ? LINE : Math.max(LINE, r.h) }));
    }
  }
  function onDouble(e: React.MouseEvent) {
    if (tool !== "select" || !canEdit || (e.target as Element).closest("textarea, .board__about")) return;
    const id = (e.target as Element).closest("[data-id]")?.getAttribute("data-id");
    const i = id && byId.get(id);
    if (i) return edit(i);
    const at = place(e);
    setEditing(add({ type: "text", x: at.x, y: at.y - LINE / 2, ...DEFAULT_SIZE.text }));
  }

  /** Keys while the board has the focus. True if it was one of ours, so the rest of the app leaves it alone. */
  function onKey(e: KeyboardEvent): boolean {
    if (e.target !== root.current) return false;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key.toLowerCase();
    if (mod && key === "a") return setSelected(shown.filter((i) => !i.locked).map((i) => i.id)), true;
    if (e.key === "Escape") return setTool("select"), setSelected([]), setOpen(null), setLooking(false), true;
    if (e.key === "=" || e.key === "+") return !mod && (zoom(1.25), true);
    if (e.key === "-") return !mod && (zoom(0.8), true);
    if (e.key === "0") return !mod && (fit(), true);
    if (!canEdit || e.altKey) return false;
    if (mod && key === "z") return e.shiftKey ? undo.redo() : undo.undo(), true;
    if (mod && key === "y") return undo.redo(), true;
    if (mod && key === "g") return e.shiftKey ? ungroup() : group(), true;
    if (mod && e.shiftKey && key === "l") return chosen.length > 0 && lock(), true;
    if (mod) return false;
    if (chosen.length) {
      if (e.key === "Delete" || e.key === "Backspace") return remove(loose.map((i) => i.id)), true;
      if (e.key === "Enter" && only) return edit(only), true;
      const step = e.shiftKey ? 1 : 10;
      const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (by) return doc.transact(() => movers().forEach((id) => changeItem(doc, id, { x: byId.get(id)!.x + by[0]!, y: byId.get(id)!.y + by[1]! })), "local"), true;
    }
    const t = TOOLS.find((x) => x.key === key && !e.shiftKey);
    return t ? (setTool(t.tool), setLooking(false), true) : false;
  }
  const onPaste = (all: File[]) => {
    const c = centre();
    void addFiles(all, { x: c.x - 120, y: c.y - 80 });
  };
  const pasted = useRef(onPaste);
  pasted.current = onPaste;
  const keys = useRef(onKey);
  keys.current = onKey;
  useEffect(() => {
    const el = root.current!;
    // Straight on the element, so it comes before the app's own shortcuts.
    const down = (e: KeyboardEvent) => {
      if (keys.current(e)) e.preventDefault();
    };
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey) zoom(Math.exp(-e.deltaY / 200), { x: e.clientX - r.left, y: e.clientY - r.top });
      else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
    };
    const paste = (e: ClipboardEvent) => {
      if (e.target !== el || !e.clipboardData?.files.length) return;
      e.preventDefault();
      pasted.current([...e.clipboardData.files]);
    };
    el.addEventListener("paste", paste);
    el.addEventListener("keydown", down);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("paste", paste);
      el.removeEventListener("keydown", down);
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  function addCard(kind: string, ref: string) {
    const c = centre();
    // A little further down for each one added in a row, so they don't hide each other.
    const taken = (y: number): number => (shown.some((i) => i.type === "card" && Math.abs(i.x - (c.x - CARD.w / 2)) < 1 && Math.abs(i.y - y) < CARD.h) ? taken(y + CARD.h + 12) : y);
    add({ type: "card", kind, ref, x: c.x - CARD.w / 2, y: taken(c.y - CARD.h / 2) });
  }

  const onScreen = (r: Rect) => ({ left: r.x * view.k + view.x, top: r.y * view.k + view.y });
  const ref = only?.type === "card" ? refs.get(`${only.kind}:${only.ref}`) : undefined;
  const words = editing ? byId.get(editing) : undefined;
  const ghost: CanvasItem | null = drag?.type === "new" ? { ...PLAIN, id: "new", z: 0, type: drag.shape, ...(drag.shape === "arrow" ? { x: drag.from.x, y: drag.from.y, w: drag.to.x - drag.from.x, h: drag.to.y - drag.from.y } : rectOf(drag.from, drag.to)) } : null;
  const px = 1 / view.k;
  const guides = drag?.type === "move" || drag?.type === "size" ? drag.guides : [];
  const whole = around(chosen.map((i) => boundsOf(i, measure)));
  const grouped = chosen.length > 1 && chosen.every((i) => i.group && i.group === chosen[0]!.group);

  return (
    <div className="board board--drawn" hidden={hidden}>
      {canEdit && (
        <div className="board__tools" role="toolbar" aria-label="Tools">
          {TOOLS.map((t) => (
            <button key={t.tool} type="button" className="quiet" aria-pressed={tool === t.tool} aria-keyshortcuts={t.key} title={`${t.label} (${t.key.toUpperCase()})`} onClick={() => (setTool(t.tool), setLooking(false), root.current!.focus({ preventScroll: true }))}>
              {t.label}
            </button>
          ))}
          <button type="button" className="quiet" aria-expanded={open === "card"} onClick={() => setOpen(open === "card" ? null : "card")}>
            Card
          </button>
          <button type="button" className="quiet" onClick={() => files.current!.click()}>
            Image or file
          </button>
          <input
            ref={files}
            type="file"
            hidden
            multiple
            onChange={(e) => {
              const all = [...(e.target.files ?? [])];
              e.target.value = "";
              const c = centre();
              void addFiles(all, { x: c.x - 120, y: c.y - 80 });
            }}
          />
          <button type="button" className="quiet" aria-expanded={open === "template"} onClick={() => setOpen(open === "template" ? null : "template")}>
            Template
          </button>
          {open === "template" && (
            <div className="board__pick">
              <ul className="board__templates">
                {(Object.keys(CANVAS_TEMPLATES) as TemplateName[]).map((t) => (
                  <li key={t}>
                    <button type="button" onClick={() => addTemplate(t)}>
                      <strong>{CANVAS_TEMPLATES[t].name}</strong> <span className="note">{CANVAS_TEMPLATES[t].about}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {open === "card" && (
            <div className="board__pick">
              <CardPicker autoFocus onPick={(e) => (addCard(e.kind, e.id), setOpen(null), root.current!.focus({ preventScroll: true }))} />
            </div>
          )}
        </div>
      )}
      <div ref={root} className={`board__area board__area--${tool}`} tabIndex={0} role="group" aria-roledescription="canvas" aria-label={`${title}: ${items.length} ${items.length === 1 ? "thing" : "things"}. The List view has all of it as text.`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)} onPointerLeave={() => point(null)} onDoubleClick={onDouble} onDragOver={(e) => canEdit && e.dataTransfer.types.includes("Files") && e.preventDefault()} onDrop={onDrop}>
        <svg aria-hidden="true">
          {snaps.grid && canEdit && view.k > 0.3 && (
            <>
              <pattern id="board-grid" width={GRID} height={GRID} patternUnits="userSpaceOnUse" patternTransform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
                <circle cx={1} cy={1} r={1} fill="#3a3d3b" />
              </pattern>
              <rect width="100%" height="100%" fill="url(#board-grid)" />
            </>
          )}
          <g ref={layer} transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {shown.map((i) => (
              <Drawn key={i.id} canvasId={canvasId} item={i} card={i.type === "card" ? refs.get(`${i.kind}:${i.ref}`) : undefined} editing={editing === i.id} />
            ))}
          </g>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`} fill="none">
            {ghost && <Drawn canvasId={canvasId} item={ghost} editing={false} />}
            {drag?.type === "draw" && <polyline points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} stroke="#ecece8" strokeWidth={2} />}
            {drag?.type === "marquee" && <rect {...size(rectOf(drag.from, drag.to))} stroke="#ecece8" strokeWidth={px} strokeDasharray={`${4 * px}`} />}
            {guides.map((g) => (g.axis === "x" ? <line key={`x${g.at}`} x1={g.at} x2={g.at} y1={g.from} y2={g.to} stroke="#e2a63b" strokeWidth={px} /> : <line key={`y${g.at}`} y1={g.at} y2={g.at} x1={g.from} x2={g.to} stroke="#e2a63b" strokeWidth={px} />))}
            {peers.flatMap((p) => p.selected.flatMap((id) => (byId.has(id) && !byId.get(id)!.hidden ? [<rect key={`${p.client}${id}`} {...size(grow(boundsOf(byId.get(id)!, measure), 6 * px))} stroke={p.color} strokeWidth={2 * px} />] : [])))}
            {chosen.map((i) => (
              <rect key={i.id} {...size(grow(boundsOf(i, measure), 4 * px))} stroke="#ecece8" strokeWidth={px} strokeDasharray={i.locked ? `${3 * px}` : undefined} />
            ))}
            {canEdit && only && !only.locked && ["box", "ellipse", "text", "sticky", "frame", "image"].includes(only.type) && <Handle name="size" at={corner(boundsOf(only, measure), 4 * px)} px={px} />}
            {canEdit && only?.type === "arrow" && !only.locked && (
              <>
                <Handle name="from" at={only} px={px} />
                <Handle name="to" at={{ x: only.x + only.w, y: only.y + only.h }} px={px} />
              </>
            )}
          </g>
        </svg>
        {peers.map(
          (p) =>
            p.cursor && (
              <span key={p.client} className="board__cursor" style={{ transform: `translate(${p.cursor.x * view.k + view.x}px, ${p.cursor.y * view.k + view.y}px)`, color: p.color }}>
                <svg width="14" height="18" aria-hidden="true">
                  <path d="M1 1v14l4-4h7z" fill="currentColor" stroke="#0e0f0f" />
                </svg>
                <span style={{ background: p.color }}>{p.name}</span>
              </span>
            ),
        )}
        {words && <Words key={words.id} item={words} view={view} onText={(v) => setItemText(doc, words.id, v)} onDone={stopEditing} />}
        {whole && !drag && !editing && (canEdit || ref) && (
          <div className="board__about board__about--over" style={{ left: `max(0px, min(${onScreen(whole).left - 4}px, 100% - 600px))`, top: Math.max(48, onScreen(whole).top - (only?.type === "frame" ? 34 : 6)) }}>
            {ref && <Link href={ref.href}>Open {kindLabel(only!.kind)}</Link>}
            {canEdit && loose.length > 0 && (
              <>
                {only && only.type !== "card" && only.type !== "draw" && (
                  <button type="button" className="quiet" onClick={() => edit(only)}>
                    {only.type === "frame" ? "Rename" : only.type === "image" ? "Describe" : "Edit words"}
                  </button>
                )}
                <button type="button" className="quiet" aria-expanded={looking} onClick={() => setLooking(!looking)}>
                  Look
                </button>
                {chosen.length > 1 && (
                  <button type="button" className="quiet" onClick={grouped ? ungroup : group}>
                    {grouped ? "Ungroup" : "Group"}
                  </button>
                )}
                <button type="button" className="quiet" onClick={() => restack(1)}>
                  To front
                </button>
                <button type="button" className="quiet" onClick={() => restack(-1)}>
                  To back
                </button>
              </>
            )}
            {canEdit && (
              <>
                <button type="button" className="quiet" onClick={lock}>
                  {chosen.every((i) => i.locked) ? "Unlock" : "Lock"}
                </button>
                {loose.length > 0 && (
                  <>
                    <button type="button" className="quiet" onClick={() => (change(loose, { hidden: true }), setSelected([]))}>
                      Hide
                    </button>
                    <button type="button" className="quiet" onClick={() => remove(loose.map((i) => i.id))}>
                      Delete
                    </button>
                  </>
                )}
              </>
            )}
          </div>
        )}
        {canEdit && looking && loose.length > 0 && !drag && !editing && (
          // To the side, so what's being changed can be seen.
          <div className="board__about board__looks" role="group" aria-label="Look" onKeyDown={(e) => e.key === "Escape" && (setLooking(false), root.current!.focus({ preventScroll: true }))}>
            <Looks items={loose} onChange={(to, which) => change(which, to)} />
          </div>
        )}
      </div>
      {(adding.busy > 0 || adding.errors.length > 0) && (
        <div className="board__said" role="status">
          {adding.busy > 0 && `Adding ${adding.busy === 1 ? "1 file" : `${adding.busy} files`}…`}
          {adding.errors.length > 0 && (
            <>
              <span className="form-error">{adding.errors.join(" ")}</span>
              <button type="button" className="quiet" onClick={() => setAdding((a) => ({ ...a, errors: [] }))}>
                Close
              </button>
            </>
          )}
        </div>
      )}
      <div className="board__zoom" role="group" aria-label="Zoom and lining up">
        {away > 0 && canEdit && (
          <button type="button" className="quiet" onClick={() => change(items.filter((i) => i.hidden), { hidden: false })}>
            Show {away} hidden
          </button>
        )}
        {canEdit && (
          <>
            <button type="button" className="quiet" aria-pressed={snaps.guides} title="Line things up with each other. Hold Alt while dragging to stop it." onClick={() => snapTo({ guides: !snaps.guides })}>
              Guides
            </button>
            <button type="button" className="quiet" aria-pressed={snaps.grid} title="Keep things to a grid. Hold Alt while dragging to stop it." onClick={() => snapTo({ grid: !snaps.grid })}>
              Grid
            </button>
          </>
        )}
        <button type="button" className="quiet" onClick={() => zoom(0.8)} aria-label="Zoom out">
          −
        </button>
        <span className="count">{Math.round(view.k * 100)}%</span>
        <button type="button" className="quiet" onClick={() => zoom(1.25)} aria-label="Zoom in">
          +
        </button>
        <button type="button" className="quiet" onClick={fit}>
          Fit
        </button>
      </div>
    </div>
  );
}

const size = (r: Rect) => ({ x: r.x, y: r.y, width: r.w, height: r.h });
const grow = (r: Rect, by: number): Rect => ({ x: r.x - by, y: r.y - by, w: r.w + 2 * by, h: r.h + 2 * by });
const corner = (r: Rect, by: number): Point => ({ x: r.x + r.w + by, y: r.y + r.h + by });

function Handle({ name, at, px }: { name: string; at: Point; px: number }) {
  return (
    <>
      <circle cx={at.x} cy={at.y} r={5 * px} fill="#ecece8" />
      <circle data-handle={name} className={`board__handle--${name}`} cx={at.x} cy={at.y} r={14 * px} fill="transparent" />
    </>
  );
}

/** The box for typing on a shape, laid over its words. */
function Words({ item, view, onText, onDone }: { item: CanvasItem; view: View; onText: (v: string) => void; onDone: () => void }) {
  const middle = item.type !== "text" && item.type !== "frame";
  const at = arrowPath(item).middle;
  const own = boundsOf(item, measure);
  // A frame's name is above it, and what a picture shows is said under it.
  const b = item.type === "arrow" ? { x: at.x - 90, y: at.y, w: 180, h: 0 } : item.type === "frame" ? { ...own, y: own.y - 24, h: LINE } : item.type === "image" ? { ...own, y: own.y + own.h + 8, h: LINE } : own;
  const inner = item.type === "ellipse" ? b.w * 0.72 : item.type === "box" || item.type === "sticky" ? b.w - 20 : b.w;
  const lines = Math.max(1, (item.type === "arrow" ? wrap(item.text, 160, measure) : linesOf(item, measure)).length);
  const tall = lines * LINE;
  return (
    <SharedText
      autoFocus
      aria-label={item.type === "frame" ? "The frame's name" : item.type === "image" ? "What the picture shows" : "Words"}
      className={item.type === "sticky" && item.fill !== "none" ? "board__words board__words--dark" : "board__words"}
      value={item.text}
      onText={onText}
      onBlur={onDone}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" || (e.key === "Enter" && (e.metaKey || e.ctrlKey))) {
          e.preventDefault();
          onDone();
        }
      }}
      style={{ width: inner + 4, height: tall, textAlign: middle ? "center" : "left", transform: `translate(${(b.x + (b.w - inner) / 2 - (middle ? 2 : 0)) * view.k + view.x}px, ${(middle ? b.y + (b.h - tall) / 2 : b.y) * view.k + view.y}px) scale(${view.k})` }}
    />
  );
}
