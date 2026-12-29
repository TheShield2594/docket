"use client";

import { useClock } from "@/components/clock";
import { useEffect, useRef } from "react";
import type { GridEvent } from "@/lib/calendar-grid";
import { dayOf, timeOnly } from "@/lib/dates";

export type Change = { event: GridEvent; starts: string; ends: string };
export type Scope = "this" | "following" | "all";
const SCOPES: Record<Scope, string> = { this: "This time only", following: "This and later times", all: "All times" };
const say = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** Before something that was dragged is moved: which times of it, and that guests will hear. */
export function AskMove({ change, tz, onAnswer }: { change: Change | null; tz: string; /** Without a scope, it stays where it was. */ onAnswer: (scope?: Scope) => void }) {
  const clock = useClock();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (change) dialog.current?.showModal();
    else dialog.current?.close();
  }, [change]);
  return (
    <dialog ref={dialog} className="help" aria-labelledby="move-h" onClose={() => change && onAnswer()}>
      {change && (
        <>
          <h2 id="move-h">Move “{change.event.title}”?</h2>
          <p>
            {say(dayOf(new Date(change.starts), change.event.allDay ? "UTC" : tz))}
            {change.event.allDay ? "" : `, ${timeOnly(new Date(change.starts), tz, clock)} to ${timeOnly(new Date(change.ends), tz, clock)}`}.{change.event.told && " Guests will be told."}
          </p>
          <div className="inline">
            {change.event.at ? (
              (Object.keys(SCOPES) as Scope[]).map((x) => (
                <button key={x} type="button" onClick={() => onAnswer(x)}>
                  {SCOPES[x]}
                </button>
              ))
            ) : (
              <button type="button" className="button--primary" onClick={() => onAnswer("this")}>
                Move it
              </button>
            )}
            <button type="button" className="quiet" onClick={() => onAnswer()}>
              Cancel
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}
