"use client";

import { wallClock } from "@platform/team/time";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useOptimistic, useRef, useState, useTransition, type FormEvent, type PointerEvent as Press } from "react";
import { reach } from "@/components/forms";
import Link from "@/components/link";
import { drawn, isOn, moment, moved, place, snap, stretched, type GridEvent } from "@/lib/calendar-grid";
import { dayLabel, dayOf, localInput, timeOnly } from "@/lib/dates";
import { addQuickly, moveEvent, planTask } from "./actions";
import { EventLine, eventClass, Said, TaskLine, type DueTask } from "./item";

/** How tall an hour is. */
const HOUR = 48;
const px = (minutes: number) => (minutes / 60) * HOUR;
const clock = (m: number) => `${String(Math.floor(m / 60) % 24).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
const head = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

interface Props {
  days: string[];
  events: GridEvent[];
  tasks: DueTask[];
  /** This person's unfinished tasks, to put somewhere. */
  plan: { id: string; title: string; ref: string; dueOn: string | null }[];
  tz: string;
  today: string;
  canEdit: boolean;
  /** Keeps time for a task that's dropped on an hour. */
  keep?: ((taskId: string, starts: string, ends: string, tz: string) => Promise<{ error?: string }>) | undefined;
  /** The minute it opens at. Half past seven unless told. */
  from?: number | undefined;
}
type Drawn = { day: string; from: number; to: number };
type Change = { event: GridEvent; starts: string; ends: string };
type Scope = "this" | "following" | "all";
const SCOPES: Record<Scope, string> = { this: "This time only", following: "This and later times", all: "All times" };

/** Days side by side with hours down the side. Draw to add an event, drag one to move it, or its lower edge to change when it ends. */
export function Grid({ days, events, tasks, plan, tz, today, canEdit, keep = planTask, from: opensAt = 450 }: Props) {
  const router = useRouter();
  const [shown, shift] = useOptimistic(events, (all: GridEvent[], c: Change) => all.map((e) => (e.href === c.event.href ? { ...e, starts: c.starts, ends: c.ends } : e)));
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const [draft, setDraft] = useState<Drawn | null>(null);
  const [adding, setAdding] = useState(false);
  const [drag, setDrag] = useState<Change | null>(null);
  const [ask, setAsk] = useState<Change | null>(null);
  const [now, setNow] = useState<Date>();
  const scroller = useRef<HTMLDivElement>(null);
  const columns = useRef<HTMLDivElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  /** Stops whatever is being dragged, if something is. */
  const stop = useRef<(() => void) | null>(null);
  /** A drag ends in a click, which mustn't open what was dragged. */
  const dragged = useRef(false);
  /** So pressing Enter twice doesn't add two. */
  const sending = useRef(false);

  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  useLayoutEffect(() => {
    if (!scroller.current || !columns.current) return;
    scroller.current.scrollTop = px(opensAt);
    // On a narrow screen not every day fits, so today's comes first.
    scroller.current.scrollLeft = (Math.max(0, days.indexOf(today)) * columns.current.offsetWidth) / days.length;
    // Only when it's opened: after that it stays where it was scrolled to.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => stop.current?.(), []);
  useEffect(() => {
    if (ask) dialog.current?.showModal();
  }, [ask]);

  /** The day and minute under the pointer. */
  const under = (x: number, y: number) => {
    const box = columns.current!.getBoundingClientRect();
    const day = Math.max(0, Math.min(days.length - 1, Math.floor(((x - box.left) / box.width) * days.length)));
    return { day, minute: Math.max(0, Math.min(1440, ((y - box.top) / HOUR) * 60)) };
  };
  /** Follows the pointer until it's let go. Escape puts things back. */
  const follow = (on: (e: PointerEvent) => void, done: (e: PointerEvent | null) => void) => {
    const move = (e: PointerEvent) => {
      const box = scroller.current!.getBoundingClientRect();
      if (e.clientY > box.bottom - 24) scroller.current!.scrollTop += 12;
      else if (e.clientY < box.top + 72) scroller.current!.scrollTop -= 12;
      on(e);
    };
    const end = (e: PointerEvent | null) => {
      stop.current?.();
      done(e);
    };
    const up = (e: PointerEvent) => end(e);
    const lost = () => end(null);
    const key = (e: KeyboardEvent) => e.key === "Escape" && end(null);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", lost);
    window.addEventListener("keydown", key);
    stop.current = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", lost);
      window.removeEventListener("keydown", key);
      stop.current = null;
    };
  };

  const draw = (e: Press) => {
    if (!canEdit || e.button !== 0 || e.pointerType === "touch" || (e.target as HTMLElement).closest("a, form, button")) return;
    e.preventDefault();
    if (adding) return setAdding(false), setDraft(null);
    (document.activeElement as HTMLElement | null)?.blur();
    const from = under(e.clientX, e.clientY);
    const to = (x: PointerEvent): Drawn => {
      const [a, b] = drawn(from.minute, under(e.clientX, x.clientY).minute);
      return { day: days[from.day]!, from: a, to: b };
    };
    setError(undefined);
    follow(
      (x) => setDraft(to(x)),
      (x) => {
        setDraft(x ? to(x) : null);
        setAdding(!!x);
      },
    );
  };
  /** A finger scrolls, so there it takes a tap. */
  const tap = (e: React.MouseEvent) => {
    if (!canEdit || (e.nativeEvent as PointerEvent).pointerType !== "touch" || (e.target as HTMLElement).closest("a, form, button")) return;
    if (adding) return setAdding(false), setDraft(null);
    const at = under(e.clientX, e.clientY);
    const [from, to] = drawn(at.minute, at.minute);
    setDraft({ day: days[at.day]!, from, to });
    setAdding(true);
  };

  const grab = (e: Press, event: GridEvent, edge: boolean) => {
    if (!event.canMove || e.button !== 0 || e.pointerType === "touch") return;
    e.preventDefault();
    e.stopPropagation();
    dragged.current = false;
    const [x0, y0] = [e.clientX, e.clientY];
    const from = under(x0, y0);
    const to = (x: PointerEvent): Change => {
      const at = under(x.clientX, x.clientY);
      const by = snap(at.minute - from.minute);
      return { event, ...(edge ? stretched(event, by, tz) : moved(event, at.day - from.day, by, tz)) };
    };
    follow(
      (x) => {
        if (!dragged.current && Math.hypot(x.clientX - x0, x.clientY - y0) < 5) return;
        dragged.current = true;
        setDrag(to(x));
      },
      (x) => {
        setDrag(null);
        if (!x || !dragged.current) return;
        const c = to(x);
        if (c.starts === event.starts && c.ends === event.ends) return;
        if (event.at || event.told) setAsk(c);
        else save(c);
      },
    );
  };
  const save = (c: Change, scope: Scope = "this") => {
    setError(undefined);
    start(async () => {
      shift(c);
      setError((await reach(() => moveEvent(c.event.id, c.event.at, c.starts, c.ends, c.event.at ? scope : "all")))?.error);
    });
  };
  const answer = (scope?: Scope) => {
    if (ask && scope) save(ask, scope);
    dialog.current?.close();
  };

  const add = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const title = String(new FormData(e.currentTarget).get("title") ?? "");
    if (!draft || sending.current) return;
    sending.current = true;
    const [a, b] = [moment(draft.day, draft.from, tz).toISOString(), moment(draft.day, draft.to, tz).toISOString()];
    start(async () => {
      const failed = (await reach(() => addQuickly(title, a, b, tz)))?.error;
      sending.current = false;
      setError(failed);
      if (failed) return;
      setAdding(false);
      setDraft(null);
    });
  };
  const more = (form: HTMLFormElement) => {
    if (!draft) return;
    const at = (m: number) => localInput(moment(draft.day, m, tz), tz);
    router.push(`/calendar/new?${new URLSearchParams({ starts: at(draft.from), ends: at(draft.to), title: String(new FormData(form).get("title") ?? "") })}`);
  };
  const drop = (e: React.DragEvent) => {
    const id = e.dataTransfer.getData("text/x-task");
    setDraft(null);
    if (!id || !canEdit) return;
    e.preventDefault();
    const at = under(e.clientX, e.clientY);
    const from = Math.min(1380, snap(at.minute));
    start(async () => setError((await reach(() => keep(id, moment(days[at.day]!, from, tz).toISOString(), moment(days[at.day]!, from + 60, tz).toISOString(), tz)))?.error));
  };

  // While it's dragged it's drawn where it would go.
  const all = drag ? shown.map((e) => (e.href === drag.event.href ? { ...e, starts: drag.starts, ends: drag.ends } : e)) : shown;
  const long = all.filter((e) => e.allDay);
  const nowDay = now && dayOf(now, tz);
  const template = { gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` };
  return (
    <>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="grid grid--hours" ref={scroller} tabIndex={0} role="region" aria-label="Hours of the day" style={{ "--days": days.length } as React.CSSProperties}>
        <div className="grid__head">
          <div className="grid__days" style={template}>
            {days.map((d) => (
              <h2 key={d} className={d === today ? "is-today" : undefined}>
                <Link href={`/calendar?view=day&day=${d}`} aria-label={`${head(d, { weekday: "long", day: "numeric", month: "long" })}${d === today ? ", today" : ""}`}>
                  {head(d, { weekday: "short" })} <span className="cal__n">{Number(d.slice(8))}</span>
                </Link>
                {canEdit && (
                  <Link href={`/calendar/new?day=${d}`} className="cal__add" aria-label={`New event on ${head(d, { day: "numeric", month: "long" })}`}>
                    +
                  </Link>
                )}
              </h2>
            ))}
          </div>
          <div className="grid__long cal" style={template}>
            {days.map((d) => (
              <ul key={d} aria-label={`All day, ${head(d, { day: "numeric", month: "long" })}`}>
                {long
                  .filter((e) => isOn(e, d, tz))
                  .map((e) => (
                    <li key={e.href}>
                      <EventLine e={e} tz={tz} time={false} />
                    </li>
                  ))}
                {tasks
                  .filter((t) => t.dueOn === d)
                  .map((t) => (
                    <li key={t.id}>
                      <TaskLine t={t} today={today} draggable={canEdit} />
                    </li>
                  ))}
              </ul>
            ))}
          </div>
        </div>
        <div className="grid__body">
          <div className="grid__hours" aria-hidden="true">
            {Array.from({ length: 23 }, (_, h) => (
              <span key={h} style={{ top: px((h + 1) * 60) }}>
                {clock((h + 1) * 60)}
              </span>
            ))}
          </div>
          <div
            className={drag ? "grid__days is-dragging" : "grid__days"}
            style={{ ...template, height: px(1440) }}
            ref={columns}
            onPointerDown={draw}
            onClick={tap}
            onDragOver={(e) => {
              if (!canEdit || !e.dataTransfer.types.includes("text/x-task")) return;
              e.preventDefault();
              const at = under(e.clientX, e.clientY);
              const from = Math.min(1380, snap(at.minute));
              setAdding(false);
              setDraft({ day: days[at.day]!, from, to: from + 60 });
            }}
            onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setDraft(null)}
            onDrop={drop}
          >
            {days.map((d, i) => (
              <div key={d} className={d === today ? "grid__col is-today" : "grid__col"}>
                <ul aria-label={head(d, { weekday: "long", day: "numeric", month: "long" })}>
                  {place(all, d, tz).map(({ event: e, from, to, lane, lanes }) => (
                    <li key={e.href} style={{ top: px(from), height: px(to - from) - 2, left: `${(lane / lanes) * 100}%`, width: `calc(${100 / lanes}% - 3px)` }}>
                      <Link
                        href={e.href}
                        draggable={false}
                        className={eventClass(e, [e.canMove && "can-move", to - from < 40 && "is-short", drag?.event.href === e.href && "is-dragged"].filter(Boolean).join(" "))}
                        onPointerDown={(x) => grab(x, e, false)}
                        onClick={(x) => {
                          if (dragged.current) x.preventDefault();
                          dragged.current = false;
                        }}
                      >
                        <span className="grid__title">{e.title}</span>{" "}
                        <time dateTime={e.starts}>
                          {timeOnly(new Date(e.starts), tz)} to {timeOnly(new Date(e.ends), tz)}
                        </time>
                        {e.location && <span className="grid__where">{e.location}</span>}
                        <Said e={e} />
                      </Link>
                      {e.canMove && dayOf(new Date(Date.parse(e.ends) - 1), tz) === d && <span className="grid__edge" aria-hidden="true" onPointerDown={(x) => grab(x, e, true)} />}
                    </li>
                  ))}
                </ul>
                {draft?.day === d && (
                  <div className="grid__draft" style={{ top: px(draft.from), height: px(draft.to - draft.from) - 2 }}>
                    {clock(draft.from)} to {clock(draft.to)}
                  </div>
                )}
                {draft?.day === d && adding && (
                  <form
                    className={i >= days.length / 2 && days.length > 1 ? "grid__add is-left" : "grid__add"}
                    style={draft.from > 1080 ? { bottom: px(1440 - draft.from) + 4 } : { top: px(draft.to) + 4 }}
                    onSubmit={add}
                    onKeyDown={(e) => {
                      if (e.key !== "Escape") return;
                      setAdding(false);
                      setDraft(null);
                    }}
                  >
                    <label>
                      <span className="sr-only">
                        Title, {clock(draft.from)} to {clock(draft.to)}
                      </span>
                      <input name="title" required maxLength={200} autoFocus autoComplete="off" placeholder="New event" />
                    </label>
                    <p className="note">Everyone in the workspace can see it.</p>
                    <div className="inline">
                      <button className="button--primary" disabled={pending}>
                        Add
                      </button>
                      <button type="button" className="quiet" onClick={(e) => more(e.currentTarget.form!)}>
                        More options
                      </button>
                    </div>
                  </form>
                )}
                {now && nowDay === d && <div className="grid__now" style={{ top: px((wallClock(now.getTime(), tz) - Date.parse(`${d}T00:00:00Z`)) / 60_000) }} aria-hidden="true" />}
              </div>
            ))}
          </div>
        </div>
      </div>
      {canEdit && plan.length > 0 && (
        <details className="edit plan">
          <summary>Plan your tasks</summary>
          <p className="note">Drag a task to a time to keep an hour for it. Only you see it.</p>
          <ul>
            {plan.map((t) => (
              <li key={t.id} draggable onDragStart={(e) => e.dataTransfer.setData("text/x-task", t.id)}>
                <span className="tag">{t.ref}</span> <span>{t.title}</span> {t.dueOn && <span className={t.dueOn < today ? "note is-late" : "note"}>due {dayLabel(t.dueOn)}</span>}
                <Link href={`/calendar/new?task=${t.id}`} aria-label={`Plan ${t.title}`}>
                  Plan
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      <dialog ref={dialog} className="help" aria-labelledby="move-h" onClose={() => setAsk(null)}>
        {ask && (
          <>
            <h2 id="move-h">Move “{ask.event.title}”?</h2>
            <p>
              {head(dayOf(new Date(ask.starts), tz), { weekday: "short", day: "numeric", month: "short" })}, {timeOnly(new Date(ask.starts), tz)} to {timeOnly(new Date(ask.ends), tz)}.{ask.event.told && " Guests will be told."}
            </p>
            <div className="inline">
              {ask.event.at ? (
                (Object.keys(SCOPES) as Scope[]).map((x) => (
                  <button key={x} type="button" onClick={() => answer(x)}>
                    {SCOPES[x]}
                  </button>
                ))
              ) : (
                <button type="button" className="button--primary" onClick={() => answer("this")}>
                  Move it
                </button>
              )}
              <button type="button" className="quiet" onClick={() => answer()}>
                Cancel
              </button>
            </div>
          </>
        )}
      </dialog>
    </>
  );
}
