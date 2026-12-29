"use client";

import { useClock } from "@/components/clock";
import { breakAfter, FOCUS_DEFAULT, FOCUS_MINUTES, focusEnd, focusLeft, focusSpent, type FocusSpan } from "@platform/team/focus";
import { useEffect, useRef, useState } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import { startFocus, stopFocus } from "../actions";

const left = (seconds: number) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

/** A timer for working on this task, and how long this person has. `elsewhere` is the other task they're timing now. */
export function Focus({ taskId, spans, elsewhere, tz, now: loaded }: { taskId: string; spans: (FocusSpan & { id: string })[]; elsewhere: string | null; tz: string; now: Date }) {
  const clock = useClock();
  const [now, setNow] = useState(loaded);
  const running = spans.find((f) => !focusEnd(f, now));
  const was = useRef<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const going = running?.id ?? null;
  useEffect(() => {
    // The clock moves on while the page is open, and stands still when nothing is being timed.
    if (!going) return;
    was.current = going;
    setOver(null);
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(t);
  }, [going]);
  const ended = spans.find((f) => f.id === was.current);
  useEffect(() => {
    if (going || !ended || ended.endedAt) return;
    // It ran out rather than being stopped.
    was.current = null;
    setOver(breakAfter(ended.minutes));
    void stopFocus(ended.id);
  }, [going, ended]);

  const done = spans.filter((f) => focusEnd(f, now));
  const total = done.reduce((n, f) => n + focusSpent(f, now), 0);
  return (
    <section className="block" aria-labelledby="focus-h">
      <h2 id="focus-h">Focus</h2>
      {running ? (
        <div className="focus">
          <span role="timer" className="focus__left">
            {left(focusLeft(running, now))}
          </span>
          <ActionButton action={stopFocus.bind(null, running.id)}>Stop</ActionButton>
        </div>
      ) : (
        <ActionForm action={startFocus.bind(null, taskId)} className="aside__add">
          <select name="minutes" defaultValue={FOCUS_DEFAULT} aria-label="How long">
            {FOCUS_MINUTES.map((m) => (
              <option key={m} value={m}>
                {m} minutes
              </option>
            ))}
          </select>
          <button>Start</button>
        </ActionForm>
      )}
      <p className="note" role="status">
        {over !== null && !running && `Time's up. Take ${over} minutes off.`}
      </p>
      {elsewhere && !running && <p className="note">You&apos;re timing “{elsewhere}” now. Starting here ends that.</p>}
      {done.length > 0 && (
        <details className="edit">
          <summary>
            {total} min in {done.length === 1 ? "1 session" : `${done.length} sessions`}
          </summary>
          <ul className="linked">
            {done.map((f) => (
              <li key={f.id}>
                <time dateTime={f.startedAt.toISOString()} title={fullDate(f.startedAt, tz, clock)}>
                  {brief(f.startedAt, tz, clock)}
                </time>{" "}
                <span className="count">{focusSpent(f, now)} min</span>
              </li>
            ))}
          </ul>
          <p className="note">Only you see this.</p>
        </details>
      )}
    </section>
  );
}
