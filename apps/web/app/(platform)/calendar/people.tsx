"use client";

import { useClock } from "@/components/clock";
import { useEffect, useRef, useState } from "react";
import { sayTime } from "@/lib/dates";
import { findTime, type Found } from "./actions";

const say = (local: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${local}Z`));

/** Who's coming, and whether they can. Only ever says that someone's busy, never with what. */
export function People({ members, chosen, when, tz, except, onPick }: { members: { id: string; name: string }[]; chosen: string[]; /** Null when there's no time to look at. */ when: { starts: string; ends: string } | null; tz: string; except?: string | undefined; onPick: (starts: string) => void }) {
  const clock = useClock();
  const [picked, setWho] = useState(chosen);
  // Who can be asked depends on who can see the event. Those who can't are kept in mind, in case that changes back.
  const who = picked.filter((id) => members.some((m) => m.id === id));
  const [found, setFound] = useState<Found | { error: string }>();
  const [finding, setFinding] = useState(false);
  const [again, setAgain] = useState(0);
  const turn = useRef(0);
  const [starts, ends, people] = [when?.starts, when?.ends, who.join()];
  useEffect(() => {
    const mine = ++turn.current;
    // What was found was for another time or other people.
    setFound(undefined);
    if (!starts || !ends || !people) return;
    const t = setTimeout(() => {
      findTime({ people: people.split(","), starts, ends, tz, except }).then(
        (f) => mine === turn.current && setFound(f),
        () => mine === turn.current && setFound({ error: "Couldn't reach the server. Check your connection and try again." }),
      );
    }, 300);
    return () => clearTimeout(t);
  }, [starts, ends, people, tz, except, again]);
  const ok = found && "people" in found ? found : undefined;
  const days = new Map<string, string[]>();
  for (const f of ok?.free ?? []) days.set(f.slice(0, 10), [...(days.get(f.slice(0, 10)) ?? []), f]);
  const partly = ok?.people.filter((p) => p.partly && who.includes(p.id)) ?? [];
  return (
    <fieldset>
      <legend>Who&apos;s coming</legend>
      {members.map((m) => {
        const p = ok?.people.find((x) => x.id === m.id);
        const on = who.includes(m.id);
        return (
          <label key={m.id} className="check">
            <input type="checkbox" name="attendee" value={m.id} checked={on} onChange={(e) => setWho(e.target.checked ? [...picked, m.id] : picked.filter((x) => x !== m.id))} /> {m.name}
            {on && p && <span className={p.busy ? "tag is-late" : "tag"}>{p.busy ? "busy then" : "free"}</span>}
          </label>
        );
      })}
      {when && who.length > 0 && (
        <div>
          <button type="button" className="quiet" aria-expanded={finding} onClick={() => setFinding(!finding)}>
            {finding ? "Hide free times" : who.length > 1 ? "Find a time everyone's free" : "Find a free time"}
          </button>
          {finding && (
            <div className="free" aria-live="polite">
              {!found && <p className="note">Looking…</p>}
              {found && "error" in found && (
                <p className="form-error">
                  {found.error}{" "}
                  <button type="button" className="quiet" onClick={() => setAgain(again + 1)}>
                    Try again
                  </button>
                </p>
              )}
              {ok?.tooLong && <p className="note">Free times can only be found for events of a day or less.</p>}
              {ok && !ok.tooLong && !days.size && <p className="note">There&apos;s no time in these two weeks that suits everyone, in the hours they&apos;ve set or office hours.</p>}
              {[...days].slice(0, 5).map(([day, its]) => (
                <div key={day} className="free__day">
                  <span>{say(its[0]!, { weekday: "short", day: "numeric", month: "short" })}</span>
                  <span className="inline">
                    {its.map((t) => (
                      <button key={t} type="button" aria-pressed={t === starts} onClick={() => onPick(t)}>
                        {sayTime(t.slice(11), clock)}
                      </button>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          )}
          {partly.length > 0 && <p className="note">{new Intl.ListFormat("en-GB").format(partly.map((p) => p.name))} may have private events too, which aren&apos;t counted here.</p>}
        </div>
      )}
    </fieldset>
  );
}
