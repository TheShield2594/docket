"use client";

import { itemsOf, LOCAL, readItems, type CanvasItem } from "@platform/team/canvas";
import { useEffect, useMemo, useRef, useState } from "react";
import * as Y from "yjs";
import { useRefs } from "@/components/refs";
import { around, attach, boundsOf } from "@/lib/canvas-geometry";
import { colourOf } from "@/lib/colours";
import { DocSync, STATE, type SyncState } from "@/lib/doc-sync";
import { Board } from "./board";
import { download, measure, toPng, toSvg } from "./drawing";
import { ItemList } from "./list";

export interface Peer {
  client: number;
  name: string;
  color: string;
  cursor: { x: number; y: number } | null;
  selected: string[];
}

const same = (a: CanvasItem, b: CanvasItem) => (Object.keys(a) as (keyof CanvasItem)[]).every((k) => (k === "points" ? a.points === b.points || (a.points.length === b.points.length && a.points.every((p, i) => p === b.points[i])) : a[k] === b[k]));

export function Canvas({ id, title, start, user, canEdit }: { id: string; title: string; start: { seq: number; update: string | null }; user: { id: string; name: string }; canEdit: boolean }) {
  const first = useRef(start);
  const [sync, setSync] = useState<DocSync | null>(null);
  const [undo, setUndo] = useState<Y.UndoManager | null>(null);
  const [can, setCan] = useState({ undo: false, redo: false });
  const [items, setItems] = useState<CanvasItem[]>([]);
  const [peers, setPeers] = useState<Peer[]>([]);
  const [state, setState] = useState<{ s: SyncState; message?: string | undefined }>({ s: "saved" });
  const [asList, setAsList] = useState(false);
  const [error, setError] = useState<string>();
  const layer = useRef<SVGGElement>(null);

  useEffect(() => {
    const sync = new DocSync("canvas", id, first.current, (s, message) => setState({ s, message }), canEdit ? user.id : null);
    const undo = new Y.UndoManager(itemsOf(sync.doc), { trackedOrigins: new Set([LOCAL]) });
    // Things that haven't changed stay the same object, so only what did is drawn again.
    const onItems = () =>
      setItems((was) => {
        const before = new Map(was.map((i) => [i.id, i]));
        return readItems(sync.doc).map((i) => {
          const old = before.get(i.id);
          return old && same(old, i) ? old : i;
        });
      });
    const onStack = () => setCan({ undo: undo.canUndo(), redo: undo.canRedo() });
    const onPeers = () =>
      setPeers([...sync.awareness.getStates()].flatMap(([client, s]) => (client !== sync.doc.clientID && s.user ? [{ client, name: String(s.user.name), color: String(s.user.color), cursor: Number.isFinite(s.cursor?.x) && Number.isFinite(s.cursor?.y) ? s.cursor : null, selected: Array.isArray(s.selected) ? s.selected : [] }] : [])));
    sync.awareness.setLocalStateField("user", { name: user.name, color: colourOf(user.id) });
    itemsOf(sync.doc).observeDeep(onItems);
    for (const e of ["stack-item-added", "stack-item-popped", "stack-cleared"] as const) undo.on(e, onStack);
    sync.awareness.on("change", onPeers);
    const onLeave = (e: BeforeUnloadEvent) => {
      if (sync.atRisk) e.preventDefault();
    };
    window.addEventListener("beforeunload", onLeave);
    sync.start();
    onItems();
    setSync(sync);
    setUndo(undo);
    return () => {
      window.removeEventListener("beforeunload", onLeave);
      sync.stop();
      undo.destroy();
      sync.doc.destroy();
    };
  }, [id, user.id, user.name]);

  const refs = useRefs(useMemo(() => items.flatMap((i) => (i.type === "card" ? [`${i.kind}:${i.ref}`] : [])), [items]));

  async function save(as: "png" | "svg") {
    const find = new Map(items.map((i) => [i.id, i]));
    const drawn = items.filter((i) => !i.hidden);
    // With room for the names above frames.
    const area = around(drawn.map((i) => boundsOf(i.type === "arrow" ? attach(i, (x) => find.get(x), measure) : i, measure)), 32);
    if (!area || !layer.current) return setError("There's nothing on it to export yet.");
    setError(undefined);
    const name = title.replace(/[^\p{L}\p{N} _-]+/gu, " ").trim() || "canvas";
    try {
      const { svg, missing } = await toSvg(layer.current, area, title);
      if (missing && !window.confirm(`${missing === 1 ? "An image" : `${missing} images`} couldn't be loaded. Export without ${missing === 1 ? "it" : "them"}?`)) return;
      download(as === "svg" ? svg : await toPng(svg, area), `${name}.${as}`);
    } catch {
      setError("Couldn't make the picture. Try SVG instead.");
    }
  }

  const people = [...new Map(peers.map((p) => [p.name, p])).values()].filter((p) => p.name !== user.name);
  return (
    <div className="editor">
      <div className="editor__bar">
        <div className="tabs" role="group" aria-label="View">
          <button type="button" aria-pressed={!asList} onClick={() => setAsList(false)}>
            Board
          </button>
          <button type="button" aria-pressed={asList} onClick={() => setAsList(true)}>
            List
          </button>
        </div>
        {canEdit && (
          <span>
            <button type="button" className="quiet" disabled={!can.undo} onClick={() => undo?.undo()}>
              Undo
            </button>
            <button type="button" className="quiet" disabled={!can.redo} onClick={() => undo?.redo()}>
              Redo
            </button>
          </span>
        )}
        <span>
          <button type="button" className="quiet" onClick={() => void save("png")}>
            Export PNG
          </button>
          <button type="button" className="quiet" onClick={() => void save("svg")}>
            Export SVG
          </button>
        </span>
        <span className="editor__who">
          {people.map((o) => (
            <span key={o.client} style={{ borderColor: o.color }}>
              {o.name}
            </span>
          ))}
        </span>
        <span className={state.s === "saved" || state.s === "saving" ? "note" : "is-late"} role="status">
          {canEdit || state.s === "refused" ? `${STATE[state.s]}${state.message ? `: ${state.message}` : ""}` : "You can look at this canvas"}
        </span>
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      {sync && undo && (
        <>
          <Board canvasId={id} sync={sync} undo={undo} items={items} refs={refs} peers={peers} canEdit={canEdit} layer={layer} hidden={asList} title={title} />
          {asList && <ItemList canvasId={id} doc={sync.doc} items={items} refs={refs} canEdit={canEdit} />}
        </>
      )}
    </div>
  );
}
