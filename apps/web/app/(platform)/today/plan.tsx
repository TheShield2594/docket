"use client";

import { JOINING, nextUp, placed, stepped, untilText, type PlanOrder } from "@platform/team/day";
import type { TaskStatus } from "@platform/team/model";
import { useEffect, useOptimistic, useRef, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { CallLink } from "@/components/call-link";
import { useClock } from "@/components/clock";
import { ActionButton, reach } from "@/components/forms";
import Link from "@/components/link";
import { TaskMark } from "@/components/task-mark";
import { offerUndo } from "@/components/undo";
import { addDays, timeOnly } from "@/lib/dates";
import { moveTask } from "../tasks/actions";
import { arrange, capture, keepNext, planFor, takeOff } from "./actions";

export interface PlanRow {
  key: string;
  id: string;
  kind: "task" | "event";
  title: string;
  href: string;
  /** For a task: its number, where it stands and when it's due, if that's worth saying. */
  ref?: string | undefined;
  status?: TaskStatus | undefined;
  due?: { text: string; late: boolean } | undefined;
  /** When it is, or the time kept for it. */
  when?: string | undefined;
  /** The event that keeps time for a task. */
  blockId?: string | undefined;
  done: boolean;
}

/** What someone means to do today, in their own order. Rows can be dragged, or moved with Alt and the arrow keys. */
export function MyDay({ day, rows, order, canEdit }: { day: string; rows: PlanRow[]; order: PlanOrder; canEdit: boolean }) {
  const [shown, show] = useOptimistic(order);
  const [, start] = useTransition();
  const [error, setError] = useState<string>();
  const [said, setSaid] = useState("");
  const [over, setOver] = useState<{ evening: boolean; before: string | null } | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const byKey = new Map(rows.map((r) => [r.key, r]));

  const put = (next: PlanOrder) => {
    if (next === shown) return;
    setError(undefined);
    start(async () => {
      show(next);
      setError((await reach(() => arrange(day, next)))?.error);
    });
  };
  const run = (action: () => Promise<{ error?: string }>, text?: string, undo?: () => Promise<{ error?: string }>) =>
    start(async () => {
      const failed = (await reach(action))?.error;
      setError(failed);
      if (!failed && text) offerUndo({ text, undo });
    });
  const latest = useRef(shown);
  useEffect(() => void (latest.current = shown), [shown]);
  /** Puts one back on today's plan before what it was before, with the time it had. The rest may have been put in another order since. */
  const back = (r: PlanRow, evening: boolean) => {
    const part = evening ? shown.evening : shown.day;
    const before = part[part.indexOf(r.key) + 1];
    return async () => {
      const result = await planFor([r.key], day, evening, r.blockId);
      return result.error ? result : arrange(day, placed(latest.current, r.key, { evening, before }));
    };
  };
  const step = (r: PlanRow, by: 1 | -1) => {
    const next = stepped(shown, r.key, by);
    put(next);
    const evening = next.evening.includes(r.key);
    const part = evening ? next.evening : next.day;
    setSaid(`${r.title}: ${part.indexOf(r.key) + 1} of ${part.length}${evening ? " this evening" : ""}`);
    // Moving to the other list makes the row anew, so what was focused is gone.
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(r.key)}"] a`)?.focus());
  };
  /** What a row dropped here would go before: this one, or the next if it's past the middle. */
  const target = (e: React.DragEvent, evening: boolean, key?: string) => {
    if (!e.dataTransfer.types.includes("text/x-plan")) return null;
    e.preventDefault();
    e.stopPropagation();
    const part = evening ? shown.evening : shown.day;
    if (!key) return { evening, before: null };
    const box = e.currentTarget.getBoundingClientRect();
    return { evening, before: e.clientY < box.top + box.height / 2 ? key : (part[part.indexOf(key) + 1] ?? null) };
  };
  const drop = (e: React.DragEvent, evening: boolean, key?: string) => {
    const to = target(e, evening, key);
    setOver(null);
    const what = e.dataTransfer.getData("text/x-plan");
    if (to && byKey.has(what)) put(placed(shown, what, to));
  };

  const part = (evening: boolean) => {
    const keys = evening ? shown.evening : shown.day;
    const at = (key: string | null) => over?.evening === evening && over.before === key;
    return (
      <ul className="rows" aria-label={evening ? "This evening" : "Today"} onDragOver={(e) => setOver(target(e, evening))} onDrop={(e) => drop(e, evening)} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(null)}>
        {keys.map((key) => {
          const r = byKey.get(key);
          if (!r) return null;
          return (
            <li
              key={key}
              data-row
              data-key={key}
              className={at(key) ? "row my-day__row is-over" : "row my-day__row"}
              draggable
              onDragStart={(e) => {
                e.dataTransfer.setData("text/x-plan", key);
                if (r.kind === "task" && canEdit) e.dataTransfer.setData("text/x-task", r.id);
              }}
              onDragEnd={() => setOver(null)}
              onDragOver={(e) => setOver(target(e, evening, key))}
              onDrop={(e) => drop(e, evening, key)}
              onKeyDown={(e) => {
                if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
                e.preventDefault();
                step(r, e.key === "ArrowUp" ? -1 : 1);
              }}
            >
              {r.status ? <TaskMark status={r.status} /> : <span className="kind">event</span>}
              <Link href={r.href} className="row__main" draggable={false}>
                <span className={r.done ? "row__line is-done" : "row__line"}>{r.title}</span>
              </Link>
              {r.when && <span className="row__due">{r.when}</span>}
              {r.due && !r.done && <span className={r.due.late ? "row__due is-late" : "row__due"}>{r.due.text}</span>}
              <select
                className="quiet"
                aria-label={`Move ${r.title}`}
                value=""
                onChange={(e) => {
                  const to = e.target.value;
                  if (to === "up" || to === "down") step(r, to === "up" ? -1 : 1);
                  else if (to === "evening") put(placed(shown, key, { evening: !evening }));
                  else if (to === "time") run(() => keepNext(r.id), `Time kept for ${r.title}`);
                  else if (to === "tomorrow") run(() => planFor([key], addDays(day, 1)), "Planned for tomorrow", back(r, evening));
                  else if (to === "off") run(() => takeOff([key]), "Taken off today's plan", back(r, evening));
                }}
              >
                <option value="" disabled>
                  Move…
                </option>
                <option value="up">Up</option>
                <option value="down">Down</option>
                <option value="evening">{evening ? "To the day" : "To this evening"}</option>
                {r.kind === "task" && !r.done && canEdit && <option value="time">To the next free hour</option>}
                {r.kind === "task" && !r.done && <option value="tomorrow">To tomorrow</option>}
                <option value="off">Off today&apos;s plan</option>
              </select>
              {r.status && canEdit && (
                <ActionButton action={moveTask.bind(null, r.id, r.done ? "todo" : "done")} hotkey="e" className="quiet" aria-label={`${r.done ? "Reopen" : "Done"}: ${r.title}`}>
                  {r.done ? "Reopen" : "Done"}
                </ActionButton>
              )}
            </li>
          );
        })}
        {!keys.length && <li className={at(null) ? "my-day__none is-over" : "my-day__none"}>{evening ? "Nothing kept for this evening. Drag something here, or choose Move." : "Nothing planned yet."}</li>}
        {keys.length > 0 && at(null) && <li className="my-day__end is-over" aria-hidden="true" />}
      </ul>
    );
  };

  const left = (keys: string[]) => keys.filter((k) => byKey.get(k)?.done === false).length;
  return (
    <div className="my-day" ref={list}>
      <section className="group" aria-labelledby="my-day">
        <h2 id="my-day">
          My Day <span className="count">{left(shown.day)}</span>
        </h2>
        {part(false)}
      </section>
      {rows.length > 0 && (
        <section className="group" aria-labelledby="my-evening">
          <h2 id="my-evening">
            This Evening <span className="count">{left(shown.evening)}</span>
          </h2>
          {part(true)}
        </section>
      )}
      <p className="sr-only" role="status">
        {said}
      </p>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** Adds a task without leaving the page. */
export function Capture() {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const sending = useRef(false);
  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const form = e.currentTarget;
    if (sending.current) return;
    sending.current = true;
    const data = new FormData(form);
    const input = form.elements.namedItem("title") as HTMLInputElement;
    start(async () => {
      const result: { error?: string; said?: string } = (await reach(() => capture(data))) ?? {};
      sending.current = false;
      setError(result.error);
      if (result.error) return;
      // Unless the next one is being typed already.
      if (input.value === data.get("title")) form.reset();
      if (result.said) offerUndo({ text: result.said });
    });
  };
  return (
    <form className="quick" onSubmit={add} aria-label="Add to today">
      <input name="title" required maxLength={200} autoComplete="off" placeholder="Add to today… “Call Sam !1 #office” or “Report friday”" aria-label="Task to add to today" />
      <label className="check" title="Nobody else will see it, admins included">
        <input type="checkbox" name="private" /> Only me
      </label>
      <button disabled={pending}>Add</button>
      {error && (
        <span className="form-error" role="alert">
          {error}
        </span>
      )}
    </form>
  );
}

export interface Meeting {
  id: string;
  title: string;
  href: string;
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}
/** The meeting that's on or comes next, kept current while the page is open. */
export function Next({ meetings, tz, now: first, calls }: { meetings: (Meeting & { meeting: string | null })[]; tz: string; now: Date; calls: boolean }) {
  const clock = useClock();
  const [now, setNow] = useState(first);
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 15_000);
    return () => clearInterval(t);
  }, []);
  const next = nextUp(meetings, now);
  if (!next) return null;
  const { event: e, minutes } = next;
  return (
    <p className="next">
      <span className="next__when">{minutes <= 0 ? `Until ${timeOnly(e.endsAt, tz, clock)}` : minutes < 60 ? `Next, ${untilText(minutes)}` : `Next, at ${timeOnly(e.startsAt, tz, clock)}`}</span>
      <Link href={e.href}>{e.title}</Link>
      {minutes <= JOINING &&
        (e.meeting ? (
          <a href={e.meeting} target="_blank" rel="noopener noreferrer" className="button">
            Join<span className="sr-only"> (opens in a new tab)</span>
          </a>
        ) : (
          calls && <CallLink id={e.id} underWay={minutes <= 0} />
        ))}
    </p>
  );
}

/** A task's row that can be dragged to a time. */
export const Offered = ({ id, draggable, children }: { id: string; draggable: boolean; children: ReactNode }) => (
  <li data-row className="row" draggable={draggable} onDragStart={(e) => e.dataTransfer.setData("text/x-task", id)}>
    {children}
  </li>
);

/** On a task's or event's own page. */
export function PlanButton({ about, on }: { about: string; on: boolean }) {
  return (
    <ActionButton action={on ? takeOff.bind(null, [about]) : planFor.bind(null, [about], undefined, undefined, undefined)} className="quiet">
      {on ? "Take off My Day" : "Add to My Day"}
    </ActionButton>
  );
}
