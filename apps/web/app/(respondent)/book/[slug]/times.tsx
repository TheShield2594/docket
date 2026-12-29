"use client";

import { addDays, dayOf, timeOnly } from "@platform/team/time";
import { useEffect, useRef, useState } from "react";
import type { Times } from "./actions";

const DAYS = 14;
export const say = (iso: string, tz: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: tz }).format(new Date(iso));
export const longDay = { weekday: "long", day: "numeric", month: "long" } as const;
/** People from outside have no setting, so they get a 12-hour clock. */
export const time = (iso: string, tz: string) => timeOnly(new Date(iso), tz, "12");
export const LOST = "Couldn't reach the server. Check your connection and try again.";

/** Free times, two weeks at a time. What `load` asks for is fixed while this is shown: give it another `key` to start again. */
export function TimePicker({ pageTz, tz, lastDay, start, load, onPick }: { pageTz: string; tz: string; lastDay: string; /** The day it was at before, to go on from. */ start?: string | undefined; load(o: { from: string; days: number }): Promise<Times>; onPick: (iso: string, from: string) => void }) {
  const [first] = useState(() => dayOf(new Date(), pageTz));
  const [from, setFrom] = useState(start ?? first);
  const [times, setTimes] = useState<string[]>();
  const [error, setError] = useState<string>();
  const loader = useRef(load);
  /** While nothing has been looked at yet, goes on to the first two weeks that have something. */
  const seeking = useRef(!start);

  useEffect(() => {
    let stale = false;
    setTimes(undefined);
    loader.current({ from, days: DAYS }).then(
      (r) => {
        if (stale) return;
        if ("error" in r) return setError(r.error);
        const next = addDays(from, DAYS);
        if (!r.times.length && seeking.current && next <= lastDay) return setFrom(next);
        seeking.current = false;
        setTimes(r.times);
      },
      () => !stale && setError(LOST),
    );
    return () => void (stale = true);
  }, [from, lastDay]);

  const days = new Map<string, string[]>();
  for (const t of times ?? []) days.set(dayOf(new Date(t), tz), [...(days.get(dayOf(new Date(t), tz)) ?? []), t]);
  const turn = (to: string) => {
    seeking.current = false;
    setError(undefined);
    setFrom(to);
  };
  const [earlier, later] = [addDays(from, -DAYS), addDays(from, DAYS)];
  return (
    <>
      <h2 className="dk-page__title" id="when">
        Choose a time
      </h2>
      <p className="dk-hint">Times are in {tz.replaceAll("_", " ")} time.</p>
      <div className="bk-turn">
        <button type="button" className="dk-button dk-button--secondary" disabled={from <= first} onClick={() => turn(earlier < first ? first : earlier)}>
          Earlier
        </button>
        <button type="button" className="dk-button dk-button--secondary" disabled={later > lastDay} onClick={() => turn(later)}>
          Later
        </button>
      </div>
      {error && (
        <p className="dk-error-text" role="alert">
          {error}
        </p>
      )}
      <div className="bk-days" aria-busy={!times && !error} aria-live="polite">
        {!times && !error && <p className="dk-hint">Loading times…</p>}
        {times?.length === 0 && <p>No times are free from {say(`${from}T12:00:00Z`, "UTC", longDay)} for two weeks.</p>}
        {[...days].map(([day, its]) => (
          <section key={day} className="bk-day" aria-labelledby={`d-${day}`}>
            <h3 id={`d-${day}`}>{say(its[0]!, tz, longDay)}</h3>
            <ul>
              {its.map((t) => (
                <li key={t}>
                  <button type="button" className="bk-pick" onClick={() => onPick(t, from)}>
                    {time(t, tz)}
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </>
  );
}
