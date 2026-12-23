"use client";

import type { EntityRef } from "@platform/team/model";
import type { RowView } from "@platform/team/server";
import { NAME, type TableField, type ViewConfig } from "@platform/team/table";
import { useState, type KeyboardEvent } from "react";
import Link from "@/components/link";
import { viewQuery } from "@/lib/view";
import { Cell, type Person } from "./cell";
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

/** Rows with a control in every cell. Tab goes across; Enter saves and goes down, Shift+Enter up. */
export function Table({ databaseId, name, fields, rows, refs, people, config, viewId, canEdit }: Props) {
  const [error, setError] = useState<string>();
  const down = (e: KeyboardEvent<HTMLElement>) => {
    const at = e.target as HTMLElement;
    if (e.key !== "Enter" || e.nativeEvent.isComposing || !(at instanceof HTMLInputElement || (at instanceof HTMLTextAreaElement && !e.shiftKey))) return;
    e.preventDefault();
    const cell = at.closest("td, th")!;
    const row = cell.parentElement!;
    const next = (e.shiftKey ? row.previousElementSibling : row.nextElementSibling)?.children[[...row.children].indexOf(cell)]?.querySelector<HTMLElement>("input, select, textarea, a, button");
    if (next) next.focus();
    else {
      // The last row: leave and come back, which saves.
      at.blur();
      at.focus();
    }
  };
  const head = (f: TableField) => {
    const by = config.sort?.field === f.id ? config.sort : undefined;
    const sort = by?.desc ? undefined : { field: f.id, desc: !!by };
    return (
      <th key={f.id} scope="col" aria-sort={by ? (by.desc ? "descending" : "ascending") : undefined}>
        <Link href={`/databases/${databaseId}?${viewQuery({ ...config, sort }, viewId)}`} title={by?.desc ? "Stop sorting" : `Sort by ${f.name}${by ? ", last first" : ""}`} scroll={false}>
          {f.name}
          {by && <span aria-hidden="true"> {by.desc ? "↓" : "↑"}</span>}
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
      <div className="grid" role="region" aria-label={`${name}, rows`} tabIndex={0}>
        <table onKeyDown={down}>
          <thead>
            <tr>{[NAME_FIELD, ...fields].map(head)}</tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const title = r.name || "Untitled";
              return (
                <tr key={r.id} data-row>
                  <th scope="row">
                    <span className="grid__name">
                      {canEdit ? <Cell databaseId={databaseId} rowId={r.id} field={NAME_FIELD} value={r.name || undefined} people={people} label={`Name of ${title}`} onError={setError} /> : <span>{title}</span>}
                      <Link href={`/databases/${databaseId}/${r.id}`} aria-label={`Open ${title}`}>
                        Open
                      </Link>
                    </span>
                  </th>
                  {fields.map((f) => {
                    const v = r.data[f.id];
                    const target = f.type === "link" ? refs[String(v)] : undefined;
                    return (
                      <td key={f.id} className={`is-${f.type}`}>
                        {canEdit ? <Cell databaseId={databaseId} rowId={r.id} field={f} value={v} target={target} people={people} label={`${f.name}, ${title}`} onError={setError} /> : <Words field={f} value={v} target={target} people={people} />}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </>
  );
}
