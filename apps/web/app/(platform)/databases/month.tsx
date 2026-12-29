"use client";

import type { RowView } from "@platform/team/server";
import { daysIn } from "@platform/team/table";
import { useEffect, useRef, useState } from "react";
import { ActionForm } from "@/components/forms";
import { addRowOn } from "./actions";
import { useDays } from "./use-days";
import { RowLink, Written } from "./row-link";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const long = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
/** How many show on one day before "more". */
const MOST = 8;

/** Rows on the days of one month. They can be dragged to another day, or moved with Shift and an arrow key. */
export function MonthOf({ databaseId, rows, dateBy, endBy, month, weeks, today, canEdit }: { databaseId: string; rows: RowView[]; dateBy: string; endBy: string | undefined; month: string; weeks: string[][]; today: string; canEdit: boolean }) {
  const { shown, move, onKeyDown, error } = useDays(databaseId, rows, dateBy, endBy);
  const [over, setOver] = useState<string | null>(null);
  const [adding, setAdding] = useState<string | null>(null);
  const [all, setAll] = useState<string | null>(null);
  const table = useRef<HTMLTableElement>(null);
  /** A row moved with the keyboard is drawn anew on its other day, so the focus has to follow it. */
  const follow = useRef<string | null>(null);
  useEffect(() => {
    const id = follow.current;
    if (!id) return;
    const its = [...(table.current?.querySelectorAll<HTMLElement>("[data-of]") ?? [])].filter((a) => a.dataset.of === id);
    if (document.activeElement === document.body) its[0]?.focus();
    else if (!its.includes(document.activeElement as HTMLElement)) follow.current = null;
  });
  const placed = shown.flatMap((r) => {
    const days = daysIn(r, { dateBy, endBy });
    return days ? [{ r, ...days }] : [];
  });
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <table className="cal" ref={table}>
        <caption className="sr-only">Rows by day{canEdit && ". Shift and an arrow key move the row that has the focus"}</caption>
        <thead>
          <tr>
            {DAYS.map((d) => (
              <th key={d} scope="col">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const its = placed.filter((x) => x.from <= day && day <= x.to);
                const some = all === day ? its : its.slice(0, MOST);
                return (
                  <td
                    key={day}
                    className={[day.slice(0, 7) !== month && "is-out", day === today && "is-today", day === over && "is-over", !its.length && adding !== day && "is-empty"].filter(Boolean).join(" ")}
                    onDragOver={(e) => {
                      if (!canEdit || !e.dataTransfer.types.includes("text/x-day")) return;
                      e.preventDefault();
                      setOver(day);
                    }}
                    onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setOver(null);
                      const [id, from] = e.dataTransfer.getData("text/x-day").split(" ");
                      if (id && from) move(id, daysBetween(from, day));
                    }}
                  >
                    <p className="cal__day">
                      <span>
                        <span className="cal__long">{long(day, { weekday: "short", day: "numeric", month: "short" })}</span>
                        <span className="cal__n" aria-hidden="true">
                          {Number(day.slice(8))}
                        </span>
                      </span>
                      {day === today && <span className="sr-only">Today</span>}
                      {canEdit && (
                        <button type="button" className="cal__add quiet" aria-label={`Add a row on ${long(day, { day: "numeric", month: "long" })}`} aria-expanded={adding === day} onClick={() => setAdding(adding === day ? null : day)}>
                          +
                        </button>
                      )}
                    </p>
                    {adding === day && (
                      <ActionForm action={addRowOn.bind(null, databaseId, dateBy, day)} reset onDone={() => setAdding(null)} className="cal__new">
                        <input name="name" required maxLength={200} autoFocus aria-label={`Name of the new row on ${long(day, { day: "numeric", month: "long" })}`} autoComplete="off" onKeyDown={(e) => e.key === "Escape" && setAdding(null)} />
                        <button>Add</button>
                      </ActionForm>
                    )}
                    <ul>
                      {some.map(({ r, from, to }) => (
                        <li key={r.id}>
                          <RowLink
                            databaseId={databaseId}
                            rowId={r.id}
                            className={canEdit ? "cal__event can-move" : "cal__event"}
                            draggable={canEdit}
                            // From the day it was taken by, so a long one keeps its place under the pointer.
                            onDragStart={(e) => e.dataTransfer.setData("text/x-day", `${r.id} ${day}`)}
                            data-of={r.id}
                            onKeyDown={
                              canEdit
                                ? (e) => {
                                    follow.current = r.id;
                                    onKeyDown(r.id, true)(e);
                                  }
                                : undefined
                            }
                          >
                            {from < day && <span aria-hidden="true">← </span>}
                            {r.name || "Untitled"} <Written on={r.written} />
                            {from < day && <span className="sr-only"> (continued)</span>}
                            {to > day && <span aria-hidden="true"> →</span>}
                          </RowLink>
                        </li>
                      ))}
                    </ul>
                    {its.length > some.length && (
                      <button type="button" className="quiet" onClick={() => setAll(day)}>
                        {its.length - some.length} more
                      </button>
                    )}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {canEdit && <p className="note">Drag a row to another day, or press Shift with an arrow key while it has the focus. Shift and a click opens it beside the calendar.</p>}
    </>
  );
}
