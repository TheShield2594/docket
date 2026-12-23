"use client";

import type { EntityRef } from "@platform/team/model";
import type { RowView } from "@platform/team/server";
import type { TableField } from "@platform/team/table";
import { useOptimistic, useState, useTransition } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { setCell } from "./actions";
import type { Person } from "./cell";
import { Words } from "./words";

const MOST = 100;

/** Rows in columns by a choice or person field. Cards can be dragged, or moved with the menu on each one. */
export function Board({ databaseId, fields, by, rows, refs, people, canEdit }: { databaseId: string; fields: TableField[]; by: TableField; rows: RowView[]; refs: Record<string, EntityRef>; people: Person[]; canEdit: boolean }) {
  const [shown, moved] = useOptimistic(rows, (all: RowView[], m: { id: string; to: string }) =>
    all.map((r) => {
      if (r.id !== m.id) return r;
      const { [by.id]: _, ...data } = r.data;
      return { ...r, data: m.to ? { ...data, [by.id]: m.to } : data };
    }),
  );
  const [, start] = useTransition();
  const [over, setOver] = useState<string | null>(null);
  const [error, setError] = useState<string>();
  const known = by.type === "choice" ? (by.options ?? []) : people;
  const former = [...new Set(rows.map((r) => String(r.data[by.id] ?? "")))].filter((v) => v && !known.some((k) => k.id === v)).map((id) => ({ id, name: "Former member" }));
  const columns = [{ id: "", name: `No ${by.name.toLowerCase()}` }, ...known, ...former];
  const at = (r: RowView) => String(r.data[by.id] ?? "");
  const move = (id: string, to: string) => {
    const row = shown.find((r) => r.id === id);
    if (!row || at(row) === to) return;
    start(async () => {
      moved({ id, to });
      setError((await reach(() => setCell(databaseId, id, by.id, to || null)))?.error);
    });
  };
  const rest = fields.filter((f) => f.id !== by.id);
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="board">
        {columns.map((col) => {
          const own = shown.filter((r) => at(r) === col.id);
          return (
            <section
              key={col.id}
              aria-labelledby={`col-${col.id}`}
              className={over === col.id ? "board__col is-over" : "board__col"}
              onDragOver={(e) => {
                if (!canEdit || !e.dataTransfer.types.includes("text/x-row")) return;
                e.preventDefault();
                setOver(col.id);
              }}
              onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
              onDrop={(e) => {
                e.preventDefault();
                setOver(null);
                move(e.dataTransfer.getData("text/x-row"), col.id);
              }}
            >
              <h2 id={`col-${col.id}`}>
                {col.name} <span className="count">{own.length}</span>
              </h2>
              <ul>
                {own.slice(0, MOST).map((r) => {
                  const title = r.name || "Untitled";
                  const facts = rest.filter((f) => r.data[f.id] !== undefined).slice(0, 4);
                  return (
                    <li key={r.id} data-row draggable={canEdit} onDragStart={(e) => e.dataTransfer.setData("text/x-row", r.id)}>
                      <Link href={`/databases/${databaseId}/${r.id}`} draggable={false}>
                        {title}
                      </Link>
                      {facts.length > 0 && (
                        <p className="card__meta">
                          {facts.map((f) => (
                            <span key={f.id} title={f.name}>
                              {f.type === "checkbox" ? f.name : <Words field={f} value={r.data[f.id]} target={refs[String(r.data[f.id])]} people={people} plain />}
                            </span>
                          ))}
                        </p>
                      )}
                      {canEdit && (
                        <select aria-label={`Move ${title}`} value={col.id} onChange={(e) => move(r.id, e.target.value)}>
                          {columns.map((c) => (
                            <option key={c.id} value={c.id}>
                              {c.name}
                            </option>
                          ))}
                        </select>
                      )}
                    </li>
                  );
                })}
              </ul>
              {own.length > MOST && <p className="note">And {own.length - MOST} more. Filter, or use the table, to see them.</p>}
            </section>
          );
        })}
      </div>
    </>
  );
}
