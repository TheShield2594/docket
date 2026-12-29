"use client";

import type { RowView } from "@platform/team/server";
import { daysIn } from "@platform/team/table";
import { useEffect, useRef, useState, type PointerEvent } from "react";
import { addDays, dayLabel } from "@/lib/dates";
import { useDays } from "./use-days";
import { RowLink, Written } from "./row-link";

const MOST = 200;
const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 86_400_000);
const monthName = (day: string) => new Intl.DateTimeFormat("en-GB", { month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** Rows as bars across three months. A bar can be dragged, and its end pulled, or both done with the keyboard. */
export function Timeline({ databaseId, rows, dateBy, endBy, from, to, today, canEdit }: { databaseId: string; rows: RowView[]; dateBy: string; endBy: string | undefined; from: string; to: string; today: string; canEdit: boolean }) {
  const { shown, move, onKeyDown, error } = useDays(databaseId, rows, dateBy, endBy);
  const [drag, setDrag] = useState<{ id: string; x: number; days: number; end: boolean } | null>(null);
  /** A click that ends a drag shouldn't open the row. */
  const dragged = useRef(false);
  const drop = useRef<() => void>(undefined);
  useEffect(() => () => drop.current?.(), []);
  const total = daysBetween(from, to) + 1;
  const days = Array.from({ length: total }, (_, i) => addDays(from, i));
  const at = (day: string) => (daysBetween(from, day) / total) * 100;
  const months = days.filter((d) => d.endsWith("-01"));
  const mondays = days.filter((d) => new Date(`${d}T00:00:00Z`).getUTCDay() === 1);
  const bars = shown.flatMap((r) => {
    const its = daysIn(r, { dateBy, endBy });
    if (!its) return [];
    const mine = drag?.id === r.id ? drag : null;
    // One with only an end moves whole, whichever way it's taken.
    const start = mine && (!mine.end || r.data[dateBy] === undefined) ? addDays(its.from, mine.days) : its.from;
    const pulled = mine ? addDays(its.to, mine.days) : its.to;
    const end = pulled < start ? start : pulled;
    // One being dragged stays, wherever it goes, or it couldn't be dragged back.
    return mine || (start <= to && end >= from) ? [{ r, start, end }] : [];
  });
  const grab = (id: string, end: boolean) => (e: PointerEvent<HTMLElement>) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    e.preventDefault();
    e.stopPropagation();
    const width = e.currentTarget.closest(".time__lane")!.getBoundingClientRect().width / total;
    const x = e.clientX;
    let moved = 0;
    dragged.current = false;
    const go = (ev: globalThis.PointerEvent) => {
      if (Math.abs(ev.clientX - x) > 3) dragged.current = true;
      moved = dragged.current ? Math.round((ev.clientX - x) / width) : 0;
      setDrag({ id, x, days: moved, end });
    };
    const stop = (save: boolean) => {
      drop.current = undefined;
      window.removeEventListener("pointermove", go);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      setDrag(null);
      // The click comes right after this, if there is one.
      setTimeout(() => (dragged.current = false));
      if (save) move(id, moved, end);
    };
    const up = () => stop(true);
    const cancel = () => stop(false);
    const key = (ev: globalThis.KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      stop(false);
    };
    drop.current = cancel;
    window.addEventListener("pointermove", go);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };
  const say = (a: string, b: string) => (a === b ? dayLabel(a) : `${dayLabel(a)} to ${dayLabel(b)}`);
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="time" role="region" aria-label="Timeline" tabIndex={0}>
        <div className="time__in">
          <div className="time__head" aria-hidden="true">
            {months.map((m) => (
              <span key={m} className="time__month" style={{ left: `${at(m)}%` }}>
                {monthName(m)}
              </span>
            ))}
            {mondays.map((m) => (
              <span key={m} className="time__week" style={{ left: `${at(m)}%` }}>
                {Number(m.slice(8))}
              </span>
            ))}
          </div>
          <div className="time__lane">
            {mondays.map((m) => (
              <span key={m} className="time__line" style={{ left: `${at(m)}%` }} />
            ))}
            {today >= from && today <= to && <span className="time__now" style={{ left: `${at(today) + 50 / total}%` }} />}
            <ul>
              {bars.slice(0, MOST).map(({ r, start, end }) => {
                const a = start < from ? from : start > to ? to : start;
                const b = end > to ? to : end < from ? from : end;
                const width = ((daysBetween(a, b) + 1) / total) * 100;
                // Beside a short bar near the right edge, the name goes on the left.
                const left = at(a);
                return (
                  <li key={r.id}>
                    <RowLink
                      databaseId={databaseId}
                      rowId={r.id}
                      className={["time__bar", canEdit && "can-move", drag?.id === r.id && "is-dragged", start < from && "is-before", end > to && "is-after"].filter(Boolean).join(" ")}
                      style={{ left: `${left}%`, width: `${width}%` }}
                      draggable={false}
                      onPointerDown={canEdit ? grab(r.id, false) : undefined}
                      onClick={(e) => dragged.current && e.preventDefault()}
                      onKeyDown={canEdit ? onKeyDown(r.id, false) : undefined}
                    >
                      <span className={left + width > 70 && width < 30 ? "time__name is-left" : width < 30 ? "time__name is-right" : "time__name"}>
                        {r.name || "Untitled"} <Written on={r.written} /> <span className="time__days">{say(start, end)}</span>
                      </span>
                      {canEdit && endBy && end <= to && <span className="time__edge" aria-hidden="true" onPointerDown={grab(r.id, true)} />}
                    </RowLink>
                  </li>
                );
              })}
            </ul>
            {!bars.length && <p className="note">No rows in these months.</p>}
          </div>
        </div>
      </div>
      {bars.length > MOST && <p className="note">And {bars.length - MOST} more. Filter to see them.</p>}
      {canEdit && <p className="note">Drag a bar{endBy ? " or its end" : ""}, or press Shift with the left or right arrow key while it has the focus{endBy ? ". With Alt as well, only its end moves" : ""}. Shift and a click opens it beside the timeline.</p>}
    </>
  );
}
