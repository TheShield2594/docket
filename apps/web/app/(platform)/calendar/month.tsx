"use client";

import { useEffect, useOptimistic, useRef, useState, useTransition, type PointerEvent as Press } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { daysMoved, isOn, type GridEvent } from "@/lib/calendar-grid";
import { dayOf } from "@/lib/dates";
import { moveEvent } from "./actions";
import { AskMove, type Change, type Scope } from "./ask";
import { EventLine, TaskLine, type DueTask } from "./item";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const long = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** A month as weeks. An event can be dragged to another day, and keeps its time. */
export function Month({ carry = "", month, weeks, events, tasks, tz, today, canEdit }: { /** What links to other days carry along. */ carry?: string; month: string; weeks: string[][]; events: GridEvent[]; tasks: DueTask[]; tz: string; today: string; canEdit: boolean }) {
  const [shown, shift] = useOptimistic(events, (all: GridEvent[], c: Change) => all.map((e) => (e.href === c.event.href ? { ...e, starts: c.starts, ends: c.ends } : e)));
  const [, start] = useTransition();
  const [error, setError] = useState<string>();
  const [ask, setAsk] = useState<Change | null>(null);
  /** What's being dragged, and the day it's over. */
  const [drag, setDrag] = useState<{ event: GridEvent; to: string | null } | null>(null);
  const stop = useRef<(() => void) | null>(null);
  /** A drag ends in a click, which mustn't open what was dragged. */
  const dragged = useRef(false);
  useEffect(() => () => stop.current?.(), []);

  const save = (c: Change, scope: Scope = "this") => {
    setError(undefined);
    start(async () => {
      shift(c);
      setError((await reach(() => moveEvent(c.event.id, c.event.at, c.starts, c.ends, c.event.at ? scope : "all")))?.error);
    });
  };
  const grab = (e: Press, event: GridEvent, from: string) => {
    dragged.current = false;
    if (!event.canMoveDay || e.button !== 0 || e.pointerType === "touch") return;
    e.preventDefault();
    const [x0, y0] = [e.clientX, e.clientY];
    const under = (x: PointerEvent) => document.elementFromPoint(x.clientX, x.clientY)?.closest<HTMLElement>("td[data-day]")?.dataset.day ?? null;
    const move = (x: PointerEvent) => {
      if (!dragged.current && Math.hypot(x.clientX - x0, x.clientY - y0) < 5) return;
      dragged.current = true;
      setDrag({ event, to: under(x) });
    };
    const end = (x: PointerEvent | null) => {
      stop.current?.();
      setDrag(null);
      const to = x && dragged.current ? under(x) : null;
      if (!to || to === from) return;
      const c = { event, ...daysMoved(event, from, to, tz) };
      if (event.at || event.told) setAsk(c);
      else save(c);
    };
    const lost = () => end(null);
    const key = (k: KeyboardEvent) => k.key === "Escape" && end(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", end);
    window.addEventListener("pointercancel", lost);
    window.addEventListener("keydown", key);
    stop.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", end);
      window.removeEventListener("pointercancel", lost);
      window.removeEventListener("keydown", key);
      stop.current = null;
    };
  };

  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <table className={drag ? "cal is-dragging" : "cal"}>
        <caption className="sr-only">Events and due tasks</caption>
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
                const its = shown.filter((e) => isOn(e, day, tz));
                const due = tasks.filter((t) => t.dueOn === day);
                const empty = !its.length && !due.length;
                return (
                  <td key={day} data-day={day} className={[day.slice(0, 7) !== month && "is-out", day === today && "is-today", empty && "is-empty", drag?.to === day && "is-over"].filter(Boolean).join(" ")}>
                    <p className="cal__day">
                      <Link href={`/calendar?view=day&day=${day}${carry}`} className="cal__to">
                        <span className="cal__long">{long(day, { weekday: "short", day: "numeric", month: "short" })}</span>
                        <span className="cal__n" aria-hidden="true">
                          {Number(day.slice(8))}
                        </span>
                      </Link>
                      {day === today && <span className="sr-only">Today</span>}
                      {canEdit && (
                        <Link href={`/calendar/new?day=${day}`} className="cal__add" aria-label={`New event on ${long(day, { day: "numeric", month: "long" })}`}>
                          +
                        </Link>
                      )}
                    </p>
                    <ul>
                      {its.map((e) => (
                        <li
                          key={e.href}
                          className={[e.canMoveDay && "can-move", drag?.event.href === e.href && "is-dragged"].filter(Boolean).join(" ") || undefined}
                          onPointerDown={(x) => grab(x, e, day)}
                          onClickCapture={(x) => {
                            if (dragged.current) {
                              x.preventDefault();
                              x.stopPropagation();
                            }
                            dragged.current = false;
                          }}
                        >
                          <EventLine e={e} tz={tz} time={!e.allDay && dayOf(new Date(e.starts), tz) === day} />
                        </li>
                      ))}
                      {due.map((t) => (
                        <li key={t.id}>
                          <TaskLine t={t} today={today} />
                        </li>
                      ))}
                    </ul>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      <AskMove
        change={ask}
        tz={tz}
        onAnswer={(scope) => {
          if (ask && scope) save(ask, scope);
          setAsk(null);
        }}
      />
    </>
  );
}
