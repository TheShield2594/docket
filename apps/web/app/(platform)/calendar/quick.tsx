"use client";

import { useClock } from "@/components/clock";
import { parseQuickEvent } from "@platform/team/event-input";
import { describeRepeat } from "@platform/team/repeat";
import { addDays, dayOf, localInput, timeOnly } from "@platform/team/time";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { reach } from "@/components/forms";
import { offerUndo } from "@/components/undo";
import { addParsed, takeBack } from "./actions";

const say = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const lasts = (minutes: number) => [Math.floor(minutes / 60) && `${Math.floor(minutes / 60)} h`, minutes % 60 && `${minutes % 60} min`].filter(Boolean).join(" ");

/** An event from one line. What was understood is shown while it's typed, and nothing is added before it's been seen. */
export function QuickEvent({ people, me, boxes, tz }: { people: { id: string; name: string }[]; me: string; boxes: { id: string; address: string }[]; tz: string }) {
  const clock = useClock();
  const router = useRouter();
  const [text, setText] = useState("");
  const [now, setNow] = useState<Date>();
  const [error, setError] = useState<string>();
  const [box, setBox] = useState(boxes[0]?.id ?? "");
  const [pending, start] = useTransition();
  useEffect(() => {
    setNow(new Date());
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  const e = now && text.trim() ? parseQuickEvent(text, { now, tz, people: people.filter((p) => p.id !== me) }) : null;
  const zone = e?.allDay ? "UTC" : tz;
  const [first, last] = e ? [dayOf(e.startsAt, zone), e.allDay ? addDays(dayOf(e.endsAt, zone), -1) : dayOf(e.endsAt, zone)] : ["", ""];
  const who = e ? [me, ...e.people] : [];
  const canInvite = boxes.length > 0 && !e?.allDay;
  const guests = e && canInvite ? e.guests : [];

  const add = () => {
    if (!e?.title || pending) return;
    start(async () => {
      const made: { error?: string; id?: string } = (await reach(() => addParsed({ title: e.title, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString(), allDay: e.allDay, tz, attendees: who, guests, mailboxId: guests.length ? box : undefined, repeat: e.repeat, location: e.location }))) ?? {};
      setError(made.error);
      const { id } = made;
      if (made.error || !id) return;
      // Unless the next one is being typed already.
      setText((now) => (now === text ? "" : now));
      // Guests have been written to by then, so there's no quiet way back.
      offerUndo({ text: `Added “${e.title}”, ${say(first)}`, undo: guests.length ? undefined : () => takeBack(id) });
    });
  };
  const more = () => {
    if (!e) return;
    const at = (d: Date) => localInput(d, zone);
    router.push(`/calendar/new?${new URLSearchParams({ title: e.title, starts: at(e.startsAt), ends: at(e.endsAt), ...(e.allDay ? { allDay: "1" } : {}), who: who.join(), ...(e.guests.length ? { guests: e.guests.join() } : {}), ...(e.location ? { location: e.location } : {}), ...(e.repeat ? { repeat: JSON.stringify(e.repeat) } : {}) })}`);
  };
  return (
    <form
      className="quick-event"
      onSubmit={(x) => {
        x.preventDefault();
        add();
      }}
    >
      <input value={text} onChange={(x) => setText(x.target.value)} onKeyDown={(x) => x.key === "Escape" && setText("")} maxLength={300} aria-label="Add an event in words" aria-describedby="quick-is" placeholder="Add an event: lunch with Sam tomorrow 1pm" autoComplete="off" />
      <div id="quick-is" aria-live="polite">
        {e && (
          <div className="quick-event__is">
            <dl className="facts">
              <div>
                <dt>Title</dt>
                <dd>{e.title || <span className="is-late">Say what it is</span>}</dd>
              </div>
              <div>
                <dt>Date</dt>
                <dd>
                  {say(first)}
                  {e.allDay && last !== first && ` to ${say(last)}`} {e.assumed.day && <span className="tag">no day given</span>}
                </dd>
              </div>
              <div>
                <dt>Time</dt>
                <dd>
                  {e.allDay ? "All day" : `${timeOnly(e.startsAt, tz, clock)} to ${timeOnly(e.endsAt, tz, clock)}${last === first ? "" : ` on ${say(last)}`}`} {e.assumed.time && <span className="tag">no time given</span>}
                </dd>
              </div>
              {!e.allDay && (
                <div>
                  <dt>Lasts</dt>
                  <dd>
                    {lasts(Math.round((e.endsAt.getTime() - e.startsAt.getTime()) / 60_000))} {e.assumed.length && <span className="tag">unless you say</span>}
                  </dd>
                </div>
              )}
              <div>
                <dt>Who</dt>
                <dd>
                  {["You", ...e.people.map((id) => people.find((p) => p.id === id)!.name), ...guests].join(", ")}
                  {e.unsure.length > 0 && <span className="quick-event__note">More than one person is called {e.unsure.join(" or ")}. Give their full name.</span>}
                  {e.guests.length > 0 && !canInvite && <span className="quick-event__note">{e.guests.join(", ")} won&apos;t be invited: {e.allDay ? "guests can't be invited to an all-day event." : "that needs a connected mailbox."}</span>}
                </dd>
              </div>
              <div>
                <dt>Repeats</dt>
                <dd>{e.repeat ? describeRepeat(e.repeat, e.startsAt, zone) : "No"}</dd>
              </div>
              {e.location && (
                <div>
                  <dt>Where</dt>
                  <dd>{e.location}</dd>
                </div>
              )}
            </dl>
            {guests.length > 0 && boxes.length > 1 && (
              <label>
                Invite from
                <select value={box} onChange={(x) => setBox(x.target.value)}>
                  {boxes.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.address}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <div className="inline">
              <button className="button--primary" disabled={pending || !e.title}>
                Add event
              </button>
              <button type="button" className="quiet" onClick={more}>
                More options
              </button>
              <span className="note">Everyone in the workspace can see it.{guests.length > 0 && " Guests are sent an invitation."}</span>
            </div>
          </div>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}
