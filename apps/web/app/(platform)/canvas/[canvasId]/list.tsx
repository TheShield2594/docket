"use client";

import { addItem, changeItem, readingOrder, removeItems, setItemText, SHAPE_LABEL, type CanvasItem, type Shape } from "@platform/team/canvas";
import { kindLabel } from "@platform/team/model";
import { useRef, useState } from "react";
import type * as Y from "yjs";
import type { Refs } from "@/components/refs";
import { TaskMark } from "@/components/task-mark";
import { around, boundsOf, DEFAULT_SIZE, frameOf } from "@/lib/canvas-geometry";
import { cardText, measure } from "./drawing";
import { Looks } from "./looks";
import { CardPicker, SharedText } from "./parts";

/** Everything on the canvas as a list, to read and change without a mouse or without seeing it. */
export function ItemList({ canvasId, doc, items, refs, canEdit }: { canvasId: string; doc: Y.Doc; items: CanvasItem[]; refs: Refs; canEdit: boolean }) {
  const [said, setSaid] = useState("");
  const [adding, setAdding] = useState<Shape>("box");
  const list = useRef<HTMLOListElement>(null);
  const order = readingOrder(items);
  const refOf = (i: CanvasItem) => refs.get(`${i.kind}:${i.ref}`);
  const nameOf = (i: CanvasItem) => {
    const words = i.type === "card" ? cardText(i, refOf(i)).title : i.text.replace(/\s+/g, " ").trim().slice(0, 60);
    return `${i.type === "card" ? kindLabel(i.kind) : SHAPE_LABEL[i.type]} ${words ? `“${words}”` : `${items.filter((o) => o.type === i.type).indexOf(i) + 1}, no words`}`;
  };
  const ends = items.filter((i) => i.type !== "arrow");
  /** Below everything else, where there's sure to be room. */
  const below = () => {
    const all = around(items.map((i) => boundsOf(i, measure)));
    return all ? { x: all.x, y: all.y + all.h + 40 } : { x: 0, y: 0 };
  };

  function remove(i: CanvasItem, row: number) {
    removeItems(doc, [i.id]);
    setSaid(`Deleted ${nameOf(i)}. Undo is above the list.`);
    // On to the next one, rather than back to the top of the page.
    requestAnimationFrame(() => {
      const rows = list.current?.children;
      (rows?.[Math.min(row, rows.length - 1)] as HTMLElement | undefined)?.focus();
    });
  }
  const EndSelect = ({ item, end }: { item: CanvasItem; end: "from" | "to" }) => (
    <label>
      {end === "from" ? "From" : "To"}
      <select value={item[end] ?? ""} disabled={!canEdit || item.locked} onChange={(e) => changeItem(doc, item.id, { [end]: e.target.value || null })}>
        <option value="">Nothing</option>
        {ends.map((o) => (
          <option key={o.id} value={o.id}>
            {nameOf(o)}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="items">
      <p className="sr-only" role="status">
        {said}
      </p>
      {order.length === 0 && <p className="note">Nothing on it yet.</p>}
      <ol ref={list} aria-label="Things on the canvas, from top to bottom">
        {order.map((i, row) => {
          const ref = refOf(i);
          const frame = frameOf(i, items, measure);
          return (
            <li key={i.id} tabIndex={-1} aria-label={nameOf(i)}>
              <div className="items__main">
                <span className="kind">{i.type === "card" ? kindLabel(i.kind) : SHAPE_LABEL[i.type].toLowerCase()}</span>
                {i.type === "card" ? (
                  <p>
                    {ref?.status && <TaskMark status={ref.status} />} {ref ? <a href={ref.href}>{ref.title}</a> : cardText(i, ref).title}
                    {ref?.detail && <span className="linked__detail">{ref.detail}</span>}
                  </p>
                ) : canEdit && !i.locked ? (
                  <SharedText value={i.text} onText={(v) => setItemText(doc, i.id, v)} rows={Math.min(6, i.text.split("\n").length)} aria-label={i.type === "draw" || i.type === "image" ? `What ${SHAPE_LABEL[i.type].toLowerCase()} ${row + 1} shows` : `Words on ${nameOf(i)}`} placeholder={i.type === "draw" || i.type === "image" ? "Say what it shows" : i.type === "arrow" ? "No label" : "No words"} />
                ) : (
                  <p>{i.text || (i.type === "draw" ? "A freehand drawing, not described" : i.type === "image" ? "An image, not described" : "No words")}</p>
                )}
                {i.type === "image" && (
                  <a href={`/api/canvas/${canvasId}/images/${i.ref}`} target="_blank" rel="noopener">
                    Open the image
                  </a>
                )}
                {(frame || i.locked || i.hidden || i.group) && <p className="note">{[frame && `In ${nameOf(frame)}`, i.group && "In a group", i.locked && "Locked", i.hidden && "Hidden from the board"].filter(Boolean).join(" · ")}</p>}
                {i.type === "arrow" && (
                  <div className="items__ends">
                    {EndSelect({ item: i, end: "from" })}
                    {EndSelect({ item: i, end: "to" })}
                  </div>
                )}
              </div>
              {canEdit && (
                <div className="items__more">
                  <button type="button" className="quiet" onClick={() => (changeItem(doc, i.id, { locked: !i.locked }), setSaid(`${i.locked ? "Unlocked" : "Locked"} ${nameOf(i)}`))} aria-label={`${i.locked ? "Unlock" : "Lock"} ${nameOf(i)}`}>
                    {i.locked ? "Unlock" : "Lock"}
                  </button>
                  <button type="button" className="quiet" onClick={() => (changeItem(doc, i.id, { hidden: !i.hidden }), setSaid(`${i.hidden ? "Showing" : "Hid"} ${nameOf(i)}`))} aria-label={`${i.hidden ? "Show" : "Hide"} ${nameOf(i)}`}>
                    {i.hidden ? "Show" : "Hide"}
                  </button>
                  {!i.locked && (
                  <>
                  <details>
                    <summary aria-label={`Look of ${nameOf(i)}`}>Look</summary>
                    <Looks items={[i]} onChange={(to) => changeItem(doc, i.id, to)} />
                  </details>
                  <details>
                    <summary aria-label={`Position of ${nameOf(i)}`}>Position</summary>
                    <div className="items__at">
                      {(["x", "y", ...(["box", "ellipse", "sticky", "frame", "image"].includes(i.type) ? (["w", "h"] as const) : i.type === "text" ? (["w"] as const) : [])] as const).map((k) => (
                        <label key={k}>
                          {{ x: "Across", y: "Down", w: "Width", h: "Height" }[k]}
                          <input type="number" step={10} value={Math.round(i[k])} onChange={(e) => e.target.value !== "" && changeItem(doc, i.id, { [k]: e.target.valueAsNumber })} />
                        </label>
                      ))}
                    </div>
                  </details>
                  <button type="button" className="quiet" onClick={() => remove(i, row)} aria-label={`Delete ${nameOf(i)}`}>
                    Delete
                  </button>
                  </>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ol>
      {canEdit && (
        <div className="items__add">
          <form
            method="post"
            aria-label="Add something"
            onSubmit={(e) => {
              e.preventDefault();
              const data = new FormData(e.currentTarget);
              const get = (k: string) => String(data.get(k) ?? "");
              const size = adding === "arrow" ? { w: 160, h: 0, from: get("from"), to: get("to") } : DEFAULT_SIZE[adding as "box"];
              addItem(doc, crypto.randomUUID(), { type: adding, ...below(), ...size, text: get("text") });
              setSaid(`Added ${SHAPE_LABEL[adding].toLowerCase()} ${get("text") ? `“${get("text")}”` : ""}`);
              e.currentTarget.reset();
            }}
          >
            <label>
              Add
              <select value={adding} onChange={(e) => setAdding(e.target.value as Shape)}>
                {(["box", "ellipse", "text", "sticky", "frame", "arrow"] as const).map((s) => (
                  <option key={s} value={s}>
                    {SHAPE_LABEL[s]}
                  </option>
                ))}
              </select>
            </label>
            {adding === "arrow" &&
              (["from", "to"] as const).map((end) => (
                <label key={end}>
                  {end === "from" ? "From" : "To"}
                  <select name={end} required defaultValue="">
                    <option value="" disabled>
                      Choose…
                    </option>
                    {ends.map((o) => (
                      <option key={o.id} value={o.id}>
                        {nameOf(o)}
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            <label>
              {adding === "arrow" ? "Label" : adding === "frame" ? "Name" : "Words"}
              <input name="text" autoComplete="off" maxLength={500} required={adding === "text"} />
            </label>
            <button>Add</button>
          </form>
          <CardPicker
            onPick={(e) => {
              addItem(doc, crypto.randomUUID(), { type: "card", ...below(), kind: e.kind, ref: e.id });
              setSaid(`Added a card for ${e.title}`);
            }}
          />
        </div>
      )}
    </div>
  );
}
