"use client";

import type { EntityRef } from "@platform/team/model";
import type { RowView } from "@platform/team/server";
import { isComputed, kindOf, NAME, readPasted, type TableField, type ViewConfig } from "@platform/team/table";
import { useRef, useState, useTransition, type ClipboardEvent, type KeyboardEvent } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { viewQuery } from "@/lib/view";
import { duplicateRows, fillRows, pasteCells } from "./actions";
import { Cell, Unsaved, type Person } from "./cell";
import { Words } from "./words";

interface Props {
  databaseId: string;
  name: string;
  fields: TableField[];
  rows: RowView[];
  refs: Record<string, EntityRef>;
  people: Person[];
  config: ViewConfig;
  viewId: string | null;
  canEdit: boolean;
}
const NAME_FIELD: TableField = { id: NAME, name: "Name", type: "text" };

/** What moving up and down goes to in a cell, which isn't the box that chooses the row. */
const CONTROL = "input:not([name=row]), select, textarea, a, button";
const cells = (n: number) => (n === 1 ? "1 cell" : `${n.toLocaleString("en-GB")} cells`);

/**
 * Rows with a control in every cell. Tab goes across; Enter saves and goes down,
 * Shift+Enter up. Cells copied from a spreadsheet go in from the one they're pasted
 * in, and Ctrl+D takes the value from the row above.
 */
export function Table({ databaseId, name, fields, rows, refs, people, config, viewId, canEdit }: Props) {
  const [error, setError] = useState<string>();
  const [said, setSaid] = useState<string>();
  const [pending, start] = useTransition();
  const [chosen, setChosen] = useState<string[]>([]);
  const body = useRef<HTMLTableSectionElement>(null);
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
  const spot = (at: EventTarget) => {
    // The box that searches for something to link is in a cell, but isn't the cell.
    if ((at as HTMLElement).closest("[role=combobox]")) return null;
    const cell = (at as HTMLElement).closest("td, th");
    const row = cell?.closest("tbody tr");
    if (!cell || !row) return null;
    return { row: [...body.current!.children].indexOf(row), column: [...row.children].indexOf(cell) };
  };
  const paste = (e: ClipboardEvent<HTMLElement>) => {
    const text = e.clipboardData.getData("text/plain");
    const block = readPasted(text);
    const at = spot(e.target);
    // Several lines in a box that holds several are just text.
    if (!canEdit || !block || !at || (e.target instanceof HTMLTextAreaElement && !text.includes("\t"))) return;
    e.preventDefault();
    run(async () => {
      const { error: why, done } = await pasteCells(databaseId, { rowIds: rows.slice(at.row).map((r) => r.id), fieldIds: columns.slice(at.column).map((f) => f.id), cells: block });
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
      if (to.row > 0) fill(field.id, rows[to.row - 1]!.id, [rows[to.row]!.id]);
      return;
    }
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(at instanceof HTMLInputElement || (at instanceof HTMLTextAreaElement && !e.shiftKey))) return;
    e.preventDefault();
    const cell = at.closest("td, th")!;
    const row = cell.parentElement!;
    const next = (e.shiftKey ? row.previousElementSibling : row.nextElementSibling)?.children[[...row.children].indexOf(cell)]?.querySelector<HTMLElement>(CONTROL);
    if (next) next.focus();
    else {
      // The last row: leave and come back, which saves.
      at.blur();
      at.focus();
    }
  };
  const head = (f: TableField) => {
    const nth = config.sorts.findIndex((x) => x.field === f.id);
    const by = config.sorts[nth];
    const sorts = by?.desc ? [] : [{ field: f.id, desc: !!by }];
    return (
      <th key={f.id} scope="col" aria-sort={by && nth === 0 ? (by.desc ? "descending" : "ascending") : undefined}>
        <Link href={`/databases/${databaseId}?${viewQuery({ ...config, sorts }, viewId)}`} title={[f.description, by?.desc ? "Stop sorting" : `Sort by ${f.name}${by ? ", last first" : ""}`].filter(Boolean).join("\n")} scroll={false}>
          {f.name}
          {by && (
            <span aria-hidden="true">
              {" "}
              {by.desc ? "↓" : "↑"}
              {config.sorts.length > 1 && nth + 1}
            </span>
          )}
        </Link>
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
      <div className="grid" role="region" aria-label={`${name}, rows`} tabIndex={0}>
        <Unsaved value={unsaved}>
        <table onKeyDown={down} onPaste={paste}>
          <thead>
            <tr>{[NAME_FIELD, ...fields].map(head)}</tr>
          </thead>
          <tbody ref={body}>
            {rows.map((r) => {
              const title = r.name || "Untitled";
              return (
                <tr key={r.id} data-row>
                  <th scope="row">
                    <span className="grid__name">
                      {canEdit && <input type="checkbox" name="row" className="grid__pick" aria-label={`Choose ${title}`} checked={picked.includes(r.id)} onChange={(e) => setChosen(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} />}
                      {canEdit ? <Cell databaseId={databaseId} rowId={r.id} field={NAME_FIELD} value={r.name || undefined} refs={refs} people={people} label={`Name of ${title}`} onError={setError} /> : <span>{title}</span>}
                      <Link href={`/databases/${databaseId}/${r.id}`} aria-label={`Open ${title}`}>
                        Open
                      </Link>
                    </span>
                  </th>
                  {fields.map((f) => {
                    const v = r.data[f.id];
                    return (
                      <td key={f.id} className={`is-${kindOf(f)}`}>
                        {canEdit ? <Cell databaseId={databaseId} rowId={r.id} field={f} value={v} refs={refs} people={people} label={`${f.name}, ${title}`} onError={setError} /> : <Words field={f} value={v} refs={refs} people={people} />}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
        </Unsaved>
      </div>
    </>
  );
}
