"use client";

import type { EntityRef } from "@platform/team/model";
import type { RowGroup, RowView } from "@platform/team/server";
import { isComputed, kindOf, NAME, readPasted, shownFields, TOTALS, WIDTH, type TableField, type ViewConfig } from "@platform/team/table";
import { useRef, useState, useTransition, type ClipboardEvent, type CSSProperties, type KeyboardEvent, type PointerEvent } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { viewQuery, withFolded, withMoved, withWidth } from "@/lib/view";
import { duplicateRows, fillRows, pasteCells } from "./actions";
import { Cell, Unsaved, type Person } from "./cell";
import { Beside, RowLink, Written } from "./row-link";
import { useLook } from "./use-look";
import { Words } from "./words";

interface Props {
  databaseId: string;
  name: string;
  fields: TableField[];
  rows: RowView[];
  /** The groups its rows are in, if they are. */
  groups: RowGroup[] | null;
  /** Which page of the rows this is. */
  page: number;
  refs: Record<string, EntityRef>;
  people: Person[];
  config: ViewConfig;
  viewId: string | null;
  canEdit: boolean;
}
const NAME_FIELD: TableField = { id: NAME, name: "Name", type: "text" };

/** What moving up and down goes to in a cell, which isn't the box that chooses the row. */
const CONTROL = "input:not([name=row]), select, textarea, a, button";
/** How far an arrow key moves the edge of a column. */
const STEP = 16;
const cells = (n: number) => (n === 1 ? "1 cell" : `${n.toLocaleString("en-GB")} cells`);

/**
 * Rows with a control in every cell. Tab goes across; Enter saves and goes down,
 * Shift+Enter up. Cells copied from a spreadsheet go in from the one they're pasted
 * in, and Ctrl+D takes the value from the row above. Columns can be dragged by
 * their headings and by their edges, which only changes the view.
 */
export function Table({ databaseId, name, fields: everyField, rows, groups, page, refs, people, config: saved, viewId, canEdit }: Props) {
  const [config, look] = useLook({ databaseId, viewId, page }, saved);
  const [error, setError] = useState<string>();
  const [said, setSaid] = useState<string>();
  const [pending, start] = useTransition();
  const [chosen, setChosen] = useState<string[]>([]);
  const table = useRef<HTMLTableElement>(null);
  /** The column whose edge is being moved, and how wide it is meanwhile. */
  const [sizing, setSizing] = useState<{ id: string; width: number } | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const fields = shownFields(everyField, config);
  const closed = config.group?.closed ?? [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  /** Each stretch of rows under one heading, as it's shown. A row with several choices can be in more than one. */
  const parts: { group: RowGroup | null; rows: RowView[] }[] = groups ? groups.map((g) => ({ group: g, rows: closed.includes(g.key) ? [] : g.rowIds.flatMap((id) => byId.get(id) ?? []) })) : [{ group: null, rows }];
  const inOrder = parts.flatMap((p) => p.rows);
  const columns = [NAME_FIELD, ...fields];
  const fillable = columns.filter((f) => !isComputed(f.type) && f.type !== "rows");
  // Rows can go while they're chosen.
  const picked = rows.filter((r) => chosen.includes(r.id)).map((r) => r.id);
  const [fillWith, setFillWith] = useState<string>(NAME);
  const [unsaved] = useState(() => new Set<() => Promise<boolean>>());
  const run = (act: () => Promise<{ error?: string; text?: string }>) => {
    const saved = Promise.all([...unsaved].map((flush) => flush()));
    start(async () => {
      let text: string | undefined;
      if ((await saved).includes(false)) return setError("A cell has something in it that couldn't be saved. Correct it, or press Escape in it, and try again.");
      const r = await reach(async () => {
        const { error: why, text: done } = await act();
        text = done;
        return { error: why };
      });
      setError(r?.error);
      setSaid(r?.error ? undefined : text);
    });
  };
  const fill = (field: string, from: string, to: string[]) =>
    run(async () => {
      const { error: why, changed = 0 } = await fillRows(databaseId, field, from, to);
      return why ? { error: why } : { text: changed ? `${cells(changed)} filled in.` : "Nothing had to change." };
    });
  /** The rows on the page, without the headings of groups. */
  const lines = () => [...table.current!.querySelectorAll<HTMLElement>("tbody > tr[data-row]")];
  const spot = (at: EventTarget) => {
    // The box that searches for something to link is in a cell, but isn't the cell.
    if ((at as HTMLElement).closest("[role=combobox]")) return null;
    const cell = (at as HTMLElement).closest("td, th");
    // The heading of a group is a row of the table, but not one of the database.
    const row = cell?.closest("tbody tr[data-row]");
    if (!cell || !row) return null;
    return { row: lines().indexOf(row as HTMLElement), column: [...row.children].indexOf(cell) };
  };
  const paste = (e: ClipboardEvent<HTMLElement>) => {
    const text = e.clipboardData.getData("text/plain");
    const block = readPasted(text);
    const at = spot(e.target);
    // Several lines in a box that holds several are just text.
    if (!canEdit || !block || !at || (e.target instanceof HTMLTextAreaElement && !text.includes("\t"))) return;
    e.preventDefault();
    run(async () => {
      const { error: why, done } = await pasteCells(databaseId, { rowIds: [...new Set(inOrder.slice(at.row).map((r) => r.id))], fieldIds: columns.slice(at.column).map((f) => f.id), cells: block });
      if (!done) return { error: why ?? "Nothing was pasted." };
      const added = done.added === 1 ? "1 row" : `${done.added} rows`;
      return { text: `${cells(done.changed)} changed${done.added ? `, ${added} added` : ""}.${done.skipped.length ? ` ${done.skipped.join(", ")} can't be pasted into, so that was left alone.` : ""}` };
    });
  };
  const down = (e: KeyboardEvent<HTMLElement>) => {
    const at = e.target as HTMLElement;
    if (canEdit && e.key.toLowerCase() === "d" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
      const to = spot(at);
      const field = to && columns[to.column];
      if (!to || !field || !fillable.includes(field)) return;
      e.preventDefault();
      if (to.row > 0) fill(field.id, inOrder[to.row - 1]!.id, [inOrder[to.row]!.id]);
      return;
    }
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(at instanceof HTMLInputElement || (at instanceof HTMLTextAreaElement && !e.shiftKey))) return;
    e.preventDefault();
    const cell = at.closest("td, th")!;
    const row = cell.parentElement!;
    const all = lines();
    const next = all[all.indexOf(row) + (e.shiftKey ? -1 : 1)]?.children[[...row.children].indexOf(cell)]?.querySelector<HTMLElement>(CONTROL);
    if (next) next.focus();
    else {
      // The last row: leave and come back, which saves.
      at.blur();
      at.focus();
    }
  };
  const widthOf = (id: string) => (sizing?.id === id ? sizing.width : config.columns?.find((c) => c.id === id)?.width);
  const sized = (id: string): CSSProperties | undefined => {
    const width = widthOf(id);
    return width ? { width, minWidth: width, maxWidth: width } : undefined;
  };
  const within = (n: number) => Math.round(Math.min(WIDTH.most, Math.max(WIDTH.least, n)));
  const settle = (id: string, width: number | undefined) => {
    setSizing(null);
    if (width !== config.columns?.find((c) => c.id === id)?.width) look(withWidth(config, everyField, id, width), { stay: true });
  };
  const grab = (id: string) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const edge = e.currentTarget;
    const from = edge.closest("th")!.getBoundingClientRect().width;
    const at = e.clientX;
    let width: number | undefined;
    edge.setPointerCapture(e.pointerId);
    const onMove = (m: globalThis.PointerEvent) => setSizing({ id, width: (width = within(from + m.clientX - at)) });
    const stop = () => {
      edge.removeEventListener("pointermove", onMove);
      edge.removeEventListener("pointerup", onUp);
      edge.removeEventListener("pointercancel", onCancel);
    };
    const onUp = () => (stop(), width === undefined ? setSizing(null) : settle(id, width));
    const onCancel = () => (stop(), setSizing(null));
    edge.addEventListener("pointermove", onMove);
    edge.addEventListener("pointerup", onUp);
    edge.addEventListener("pointercancel", onCancel);
  };
  /** The arrow keys move the edge, and letting go of them keeps it there. */
  const nudge = (id: string) => (e: KeyboardEvent<HTMLElement>) => {
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const now = sizing?.id === id ? sizing.width : e.currentTarget.closest("th")!.getBoundingClientRect().width;
    setSizing({ id, width: within(now + (e.key === "ArrowRight" ? STEP : -STEP)) });
  };
  const fold = (g: RowGroup) => look(withFolded(config, g.key, !closed.includes(g.key)), { stay: true });
  const row = (r: RowView) => {
    const title = r.name || "Untitled";
    return (
      <tr key={r.id} data-row>
        <th scope="row" style={sized(NAME)}>
          <span className="grid__name">
            {canEdit && <input type="checkbox" name="row" className="grid__pick" aria-label={`Choose ${title}`} checked={picked.includes(r.id)} onChange={(e) => setChosen(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />}
            {canEdit ? <Cell databaseId={databaseId} rowId={r.id} field={NAME_FIELD} value={r.name || undefined} refs={refs} people={people} label={`Name of ${title}`} onError={setError} /> : <span>{title}</span>}
            <Written on={r.written} />
            <RowLink databaseId={databaseId} rowId={r.id} aria-label={`Open ${title}`}>
              Open
            </RowLink>
            <Beside databaseId={databaseId} rowId={r.id} title={title} />
          </span>
        </th>
        {fields.map((f) => {
          const v = r.data[f.id];
          return (
            <td key={f.id} className={`is-${kindOf(f)}`} style={sized(f.id)}>
              {canEdit ? <Cell databaseId={databaseId} rowId={r.id} field={f} value={v} refs={refs} people={people} label={`${f.name}, ${title}`} onError={setError} /> : <Words field={f} value={v} refs={refs} people={people} />}
            </td>
          );
        })}
      </tr>
    );
  };
  const head = (f: TableField) => {
    const nth = config.sorts.findIndex((x) => x.field === f.id);
    const by = config.sorts[nth];
    const sorts = by?.desc ? [] : [{ field: f.id, desc: !!by }];
    return (
      <th
        key={f.id}
        scope="col"
        aria-sort={by && nth === 0 ? (by.desc ? "descending" : "ascending") : undefined}
        style={sized(f.id)}
        className={over === f.id ? "is-over" : undefined}
        // The name is always first.
        draggable={f.id !== NAME && !sizing}
        onDragStart={(e) => e.dataTransfer.setData("text/x-field", f.id)}
        onDragOver={(e) => {
          if (f.id === NAME || !e.dataTransfer.types.includes("text/x-field")) return;
          e.preventDefault();
          setOver(f.id);
        }}
        onDragLeave={() => setOver(null)}
        onDrop={(e) => {
          const id = e.dataTransfer.getData("text/x-field");
          setOver(null);
          if (!id || id === f.id) return;
          e.preventDefault();
          look(withMoved(config, everyField, id, f.id), { stay: true });
        }}
      >
        <Link draggable={false} href={`/databases/${databaseId}?${viewQuery({ ...config, sorts }, viewId)}`} title={[f.description, by?.desc ? "Stop sorting" : `Sort by ${f.name}${by ? ", last first" : ""}`].filter(Boolean).join("\n")} scroll={false}>
          {f.name}
          {by && (
            <span aria-hidden="true">
              {" "}
              {by.desc ? "↓" : "↑"}
              {config.sorts.length > 1 && nth + 1}
            </span>
          )}
        </Link>
        <span
          className="grid__side"
          role="separator"
          aria-orientation="vertical"
          aria-label={`Width of ${f.name}`}
          aria-valuemin={WIDTH.least}
          aria-valuemax={WIDTH.most}
          aria-valuenow={widthOf(f.id)}
          aria-valuetext={widthOf(f.id) ? undefined : "As wide as it needs"}
          tabIndex={0}
          title="Drag to change how wide this is. Twice in a row puts it back."
          onPointerDown={grab(f.id)}
          onDoubleClick={() => settle(f.id, undefined)}
          onKeyDown={nudge(f.id)}
          onKeyUp={() => sizing?.id === f.id && settle(f.id, sizing.width)}
          onBlur={() => sizing?.id === f.id && settle(f.id, sizing.width)}
        />
      </th>
    );
  };
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <p className="note" role="status" hidden={!said && !pending}>
        {pending ? "Saving…" : said}
      </p>
      {picked.length > 0 && (
        <div className="several" role="group" aria-label="Do to the chosen rows">
          <span aria-live="polite">{picked.length} chosen</span>
          <button type="button" className="quiet" disabled={pending} onClick={() => run(async () => ({ text: picked.length === 1 ? "1 row copied." : `${picked.length} rows copied.`, ...(await duplicateRows(databaseId, picked)) }))}>
            Duplicate
          </button>
          {picked.length > 1 && (
            <>
              <select aria-label="Field to fill" value={fillWith} onChange={(e) => setFillWith(e.target.value)}>
                {fillable.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
              <button type="button" className="quiet" disabled={pending} onClick={() => window.confirm(`Put what the first of them has in “${columns.find((f) => f.id === fillWith)?.name}” in the other ${picked.length === 2 ? "one" : picked.length - 1} too? What's there now is replaced.`) && fill(fillWith, picked[0]!, picked.slice(1))}>
                Fill from the first
              </button>
            </>
          )}
          <button type="button" className="quiet" onClick={() => setChosen([])}>
            Choose none
          </button>
        </div>
      )}
      <div className={config.freeze ? "grid is-frozen" : "grid"} role="region" aria-label={`${name}, rows`} tabIndex={0}>
        <Unsaved value={unsaved}>
        <table ref={table} onKeyDown={down} onPaste={paste}>
          <thead>
            <tr>{[NAME_FIELD, ...fields].map(head)}</tr>
          </thead>
          {parts.map(({ group: g, rows: own }) =>
            g ? (
              <tbody key={g.key}>
                <tr className="grid__group">
                  <th scope="rowgroup" style={sized(NAME)}>
                    <button type="button" className="quiet" aria-expanded={!closed.includes(g.key)} onClick={() => fold(g)}>
                      <span aria-hidden="true">{closed.includes(g.key) ? "▸" : "▾"}</span> {g.label}
                    </button>{" "}
                    <span className="count" title={g.count === 1 ? "1 row" : `${g.count} rows`}>
                      {g.count}
                    </span>
                    {g.more && <span className="note"> continued</span>}
                    {/* What's totalled of a field that isn't shown still has to be somewhere. */}
                    {g.totals.filter((x) => x.text && !fields.some((f) => f.id === x.field)).map((x) => (
                      <span key={x.field} className="grid__total">
                        <span className="note">
                          {everyField.find((f) => f.id === x.field)?.name}, {TOTALS[x.how].toLowerCase()}
                        </span>{" "}
                        {x.text}
                      </span>
                    ))}
                  </th>
                  {fields.map((f) => {
                    const total = g.totals.find((x) => x.field === f.id && x.text);
                    return (
                      <td key={f.id} style={sized(f.id)}>
                        {total && (
                          <span className="grid__total">
                            <span className="note">{TOTALS[total.how]}</span> {total.text}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
                {own.map(row)}
              </tbody>
            ) : (
              <tbody key="">{own.map(row)}</tbody>
            ),
          )}
        </table>
        </Unsaved>
      </div>
    </>
  );
}
