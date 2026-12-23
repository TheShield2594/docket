"use client";

import { addItem, changeItem, removeItems, setItemText, type CanvasItem } from "@platform/team/canvas";
import { kindLabel } from "@platform/team/model";
import { useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type * as Y from "yjs";
import Link from "@/components/link";
import type { Refs } from "@/components/refs";
import { around, attach, boundsOf, CARD, DEFAULT_SIZE, LINE, linesOf, overlaps, simplify, wrap, type Point, type Rect } from "@/lib/canvas-geometry";
import type { DocSync } from "@/lib/doc-sync";
import type { Peer } from "./canvas";
import { Drawn, measure } from "./drawing";
import { CardPicker, SharedText } from "./parts";

type Tool = "select" | "hand" | "box" | "ellipse" | "text" | "arrow" | "draw";
const TOOLS: { tool: Tool; label: string; key: string }[] = [
  { tool: "select", label: "Select", key: "v" },
  { tool: "hand", label: "Move around", key: "h" },
  { tool: "box", label: "Box", key: "r" },
  { tool: "ellipse", label: "Ellipse", key: "o" },
  { tool: "text", label: "Text", key: "t" },
  { tool: "arrow", label: "Arrow", key: "a" },
  { tool: "draw", label: "Draw", key: "d" },
];

/** What the pointer is doing. Nothing is written to the document until it's let go. */
type Drag =
  | { type: "pan"; from: Point; view: View }
  | { type: "move"; from: Point; by: Point }
  | { type: "marquee"; from: Point; to: Point; had: string[] }
  | { type: "size"; id: string; from: Point; by: Point }
  | { type: "end"; id: string; end: "from" | "to"; at: Point }
  | { type: "new"; shape: "box" | "ellipse" | "text" | "arrow"; from: Point; to: Point }
  | { type: "draw"; points: Point[] };
interface View {
  x: number;
  y: number;
  k: number;
}
const clampZoom = (k: number) => Math.max(0.1, Math.min(4, k));
const rectOf = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

interface Props {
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

export function Board({ sync, undo, items, refs, peers, canEdit, layer, hidden, title }: Props) {
  const { doc, awareness } = sync;
  const root = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>({ x: 0, y: 0, k: 1 });
  const [tool, setTool] = useState<Tool>("select");
  const [selected, setSelected] = useState<string[]>([]);
  const [editing, setEditing] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const [picking, setPicking] = useState(false);

  /** Everything as it looks this moment: with what's being dragged where it's been dragged to, and arrows following. */
  const { shown, byId } = useMemo(() => {
    const raw = new Map(items.map((i) => [i.id, i]));
    const moving = new Set(drag?.type === "move" ? selected : []);
    const base = items.map((i): CanvasItem => {
      if (drag?.type === "move" && moving.has(i.id)) {
        if (i.type !== "arrow") return { ...i, x: i.x + drag.by.x, y: i.y + drag.by.y };
        // An arrow that's dragged away lets go of what isn't coming with it.
        const now = attach(i, (id) => raw.get(id), measure);
        return { ...now, x: now.x + drag.by.x, y: now.y + drag.by.y, from: i.from && moving.has(i.from) ? i.from : null, to: i.to && moving.has(i.to) ? i.to : null };
      }
      if (drag?.type === "size" && drag.id === i.id) return { ...i, w: Math.max(40, i.w + drag.by.x), h: Math.max(LINE, i.h + drag.by.y) };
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
    return { shown, byId };
  }, [items, drag, selected]);

  const chosen = selected.flatMap((id) => byId.get(id) ?? []);
  const only = chosen.length === 1 ? chosen[0]! : null;
  const place = (e: { clientX: number; clientY: number }): Point => {
    const r = root.current!.getBoundingClientRect();
    return { x: (e.clientX - r.left - view.x) / view.k, y: (e.clientY - r.top - view.y) / view.k };
  };
  /** The front-most thing there that an arrow can be attached to. */
  const under = (p: Point, not?: string) => shown.filter((i) => i.type !== "arrow" && i.type !== "draw" && i.id !== not && overlaps(boundsOf(i, measure), { x: p.x, y: p.y, w: 0.1, h: 0.1 })).at(-1);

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
    undo.stopCapturing();
    doc.transact(() => {
      // Arrows left pointing at nothing stay where they were.
      for (const i of shown) if (i.type === "arrow" && !ids.includes(i.id) && ((i.from && ids.includes(i.from)) || (i.to && ids.includes(i.to)))) changeItem(doc, i.id, { x: i.x, y: i.y, w: i.w, h: i.h, from: i.from && ids.includes(i.from) ? null : i.from, to: i.to && ids.includes(i.to) ? null : i.to });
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
  function edit(i: CanvasItem) {
    if (!canEdit || i.type === "card" || i.type === "draw") return;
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
    if (e.button > 1 || (e.target as Element).closest("textarea")) return;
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
    if (handle && only) return setDrag(handle === "size" ? { type: "size", id: only.id, from: at, by: { x: 0, y: 0 } } : { type: "end", id: only.id, end: handle as "from" | "to", at });
    if (id) {
      if (e.shiftKey) return setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
      if (!selected.includes(id)) setSelected([id]);
      if (canEdit) setDrag({ type: "move", from: at, by: { x: 0, y: 0 } });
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
      case "move":
      case "size":
        return setDrag({ ...drag, by: { x: at.x - drag.from.x, y: at.y - drag.from.y } });
      case "end":
        return setDrag({ ...drag, at });
      case "new":
        return setDrag({ ...drag, to: at });
      case "draw":
        return setDrag({ ...drag, points: [...drag.points, at] });
      case "marquee": {
        const area = rectOf(drag.from, at);
        setSelected([...new Set([...drag.had, ...shown.filter((i) => overlaps(boundsOf(i, measure), area)).map((i) => i.id)])]);
        return setDrag({ ...drag, to: at });
      }
    }
  }
  function onUp() {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.type === "move" && Math.hypot(d.by.x, d.by.y) * view.k > 2) keep(chosen);
    if (d.type === "size") keep(chosen);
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
      const r = far ? rectOf(d.from, d.to) : { ...d.from, ...size };
      setEditing(add({ type: d.shape, x: r.x, y: r.y, w: Math.max(40, r.w), h: d.shape === "text" ? LINE : Math.max(LINE, r.h) }));
    }
  }
  function onDouble(e: React.MouseEvent) {
    if (tool !== "select" || !canEdit || (e.target as Element).closest("textarea")) return;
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
    if (mod && key === "a") return setSelected(items.map((i) => i.id)), true;
    if (e.key === "Escape") return setTool("select"), setSelected([]), setPicking(false), true;
    if (e.key === "=" || e.key === "+") return !mod && (zoom(1.25), true);
    if (e.key === "-") return !mod && (zoom(0.8), true);
    if (e.key === "0") return !mod && (fit(), true);
    if (!canEdit || e.altKey) return false;
    if (mod && key === "z") return e.shiftKey ? undo.redo() : undo.undo(), true;
    if (mod && key === "y") return undo.redo(), true;
    if (mod) return false;
    if (selected.length) {
      if (e.key === "Delete" || e.key === "Backspace") return remove(selected), true;
      if (e.key === "Enter" && only) return edit(only), true;
      const step = e.shiftKey ? 1 : 10;
      const by = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] }[e.key];
      if (by) return doc.transact(() => chosen.forEach((i) => changeItem(doc, i.id, { x: i.x + by[0]!, y: i.y + by[1]! })), "local"), true;
    }
    const t = TOOLS.find((x) => x.key === key && !e.shiftKey);
    return t ? (setTool(t.tool), true) : false;
  }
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
    el.addEventListener("keydown", down);
    el.addEventListener("wheel", wheel, { passive: false });
    return () => {
      el.removeEventListener("keydown", down);
      el.removeEventListener("wheel", wheel);
    };
  }, []);

  function addCard(kind: string, ref: string) {
    const r = root.current!.getBoundingClientRect();
    const c = place({ clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 });
    // A little further down for each one added in a row, so they don't hide each other.
    const taken = (y: number): number => (shown.some((i) => i.type === "card" && Math.abs(i.x - (c.x - CARD.w / 2)) < 1 && Math.abs(i.y - y) < CARD.h) ? taken(y + CARD.h + 12) : y);
    add({ type: "card", kind, ref, x: c.x - CARD.w / 2, y: taken(c.y - CARD.h / 2) });
  }

  const onScreen = (r: Rect) => ({ left: r.x * view.k + view.x, top: r.y * view.k + view.y });
  const ref = only?.type === "card" ? refs.get(`${only.kind}:${only.ref}`) : undefined;
  const words = editing ? byId.get(editing) : undefined;
  const ghost: CanvasItem | null = drag?.type === "new" ? { ...({ id: "new", z: 0, text: "", points: [], from: null, to: null, kind: "", ref: "" } as const), points: [], type: drag.shape, ...(drag.shape === "arrow" ? { x: drag.from.x, y: drag.from.y, w: drag.to.x - drag.from.x, h: drag.to.y - drag.from.y } : rectOf(drag.from, drag.to)) } : null;
  const px = 1 / view.k;

  return (
    <div className="board" hidden={hidden}>
      {canEdit && (
        <div className="board__tools" role="toolbar" aria-label="Tools">
          {TOOLS.map((t) => (
            <button key={t.tool} type="button" className="quiet" aria-pressed={tool === t.tool} aria-keyshortcuts={t.key} title={`${t.label} (${t.key.toUpperCase()})`} onClick={() => (setTool(t.tool), root.current!.focus({ preventScroll: true }))}>
              {t.label}
            </button>
          ))}
          <button type="button" className="quiet" aria-expanded={picking} onClick={() => setPicking(!picking)}>
            Card
          </button>
          {picking && (
            <div className="board__pick">
              <CardPicker autoFocus onPick={(e) => (addCard(e.kind, e.id), setPicking(false), root.current!.focus({ preventScroll: true }))} />
            </div>
          )}
        </div>
      )}
      <div ref={root} className={`board__area board__area--${tool}`} tabIndex={0} role="group" aria-roledescription="canvas" aria-label={`${title}: ${items.length} ${items.length === 1 ? "thing" : "things"}. The List view has all of it as text.`} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => setDrag(null)} onPointerLeave={() => point(null)} onDoubleClick={onDouble}>
        <svg aria-hidden="true">
          <g ref={layer} transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {shown.map((i) => (
              <Drawn key={i.id} item={i} card={i.type === "card" ? refs.get(`${i.kind}:${i.ref}`) : undefined} editing={editing === i.id} />
            ))}
          </g>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`} fill="none">
            {ghost && <Drawn item={ghost} editing={false} />}
            {drag?.type === "draw" && <polyline points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} stroke="#ecece8" strokeWidth={2} />}
            {drag?.type === "marquee" && <rect {...size(rectOf(drag.from, drag.to))} stroke="#ecece8" strokeWidth={px} strokeDasharray={`${4 * px}`} />}
            {peers.flatMap((p) => p.selected.flatMap((id) => (byId.has(id) ? [<rect key={`${p.client}${id}`} {...size(grow(boundsOf(byId.get(id)!, measure), 6 * px))} stroke={p.color} strokeWidth={2 * px} />] : [])))}
            {chosen.map((i) => (
              <rect key={i.id} {...size(grow(boundsOf(i, measure), 4 * px))} stroke="#ecece8" strokeWidth={px} />
            ))}
            {canEdit && only && ["box", "ellipse", "text"].includes(only.type) && <Handle name="size" at={corner(boundsOf(only, measure), 4 * px)} px={px} />}
            {canEdit && only?.type === "arrow" && (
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
        {only && !drag && !editing && (
          <div className="board__about" style={{ left: Math.max(0, onScreen(boundsOf(only, measure)).left - 4), top: Math.max(4, onScreen(boundsOf(only, measure)).top - 48) }} onPointerDown={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()}>
            {ref && <Link href={ref.href}>Open {kindLabel(only.kind)}</Link>}
            {canEdit && only.type !== "card" && only.type !== "draw" && (
              <button type="button" className="quiet" onClick={() => edit(only)}>
                Edit words
              </button>
            )}
            {canEdit && (
              <>
                <button type="button" className="quiet" onClick={() => changeItem(doc, only.id, { z: Math.max(...items.map((i) => i.z)) + 1 })}>
                  To front
                </button>
                <button type="button" className="quiet" onClick={() => remove([only.id])}>
                  Delete
                </button>
              </>
            )}
          </div>
        )}
      </div>
      <div className="board__zoom" role="group" aria-label="Zoom">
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
  const middle = item.type !== "text";
  const b = item.type === "arrow" ? { x: item.x + item.w / 2 - 90, y: item.y + item.h / 2, w: 180, h: 0 } : boundsOf(item, measure);
  const inner = item.type === "ellipse" ? b.w * 0.72 : item.type === "box" ? b.w - 20 : b.w;
  const lines = Math.max(1, (item.type === "arrow" ? wrap(item.text, 160, measure) : linesOf(item, measure)).length);
  const tall = lines * LINE;
  return (
    <SharedText
      autoFocus
      aria-label="Words"
      className="board__words"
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
