"use client";

import { addDays, dayOf } from "@platform/team/time";
import type { PublicPage } from "@platform/team/server";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BookRequest, BookResult, Times } from "./actions";

const DAYS = 14;
interface Props {
  page: PublicPage;
  stamp: string;
  trap: string;
  load(o: { minutes: number; from: string; days: number }): Promise<Times>;
  book(r: BookRequest): Promise<BookResult>;
}

const say = (iso: string, tz: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: tz }).format(new Date(iso));
const longDay = { weekday: "long", day: "numeric", month: "long" } as const;
const time = { hour: "2-digit", minute: "2-digit" } as const;
const lengthOf = (m: number) => (m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);
const LOST = "Couldn't reach the server. Check your connection and try again.";

export function Booking({ page, stamp, trap, load, book }: Props) {
  // Known only in the browser, so nothing with a time in it is drawn before that.
  const [tz, setTz] = useState<string>();
  const [minutes, setMinutes] = useState(page.durations[0]!);
  const [from, setFrom] = useState<string>();
  const [first, setFirst] = useState<string>();
  const [times, setTimes] = useState<string[]>();
  const [error, setError] = useState<string>();
  const [chosen, setChosen] = useState<string>();
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<Extract<BookResult, { ok: true }>>();
  const heading = useRef<HTMLHeadingElement>(null);
  const loader = useRef(load);
  /** While nothing has been looked at yet, goes on to the first two weeks that have something. */
  const seeking = useRef(true);
  const [again, setAgain] = useState(0);

  useEffect(() => {
    setTz(Intl.DateTimeFormat().resolvedOptions().timeZone);
    const today = dayOf(new Date(), page.tz);
    setFirst(today);
    setFrom(today);
  }, [page.tz]);

  useEffect(() => {
    if (!from) return;
    let stale = false;
    setTimes(undefined);
    loader.current({ minutes, from, days: DAYS }).then(
      (r) => {
        if (stale) return;
        if ("error" in r) return setError(r.error);
        const next = addDays(from, DAYS);
        if (!r.times.length && seeking.current && next <= page.lastDay) return setFrom(next);
        seeking.current = false;
        setTimes(r.times);
      },
      () => !stale && setError(LOST),
    );
    return () => void (stale = true);
  }, [minutes, from, again, page.lastDay]);

  useEffect(() => {
    if (chosen || done) heading.current?.focus();
  }, [chosen, done]);

  if (!tz || !from || !first) return <p className="dk-hint">Loading times…</p>;

  if (done)
    return (
      <section>
        <h2 className="dk-page__title" tabIndex={-1} ref={heading}>
          You&apos;re booked
        </h2>
        <p>
          <strong>
            {say(done.startsAt, tz, longDay)}, {say(done.startsAt, tz, time)} to {say(done.endsAt, tz, time)}
          </strong>{" "}
          ({tz.replaceAll("_", " ")} time), with {new Intl.ListFormat("en-GB").format(done.with)}.
        </p>
        <p>An invitation is on its way to your email, to add to your calendar. If you can&apos;t come, decline it there.</p>
      </section>
    );

  if (chosen) {
    const send = async (e: FormEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (sending) return;
      const data = new FormData(e.currentTarget);
      const text = (k: string) => String(data.get(k) ?? "");
      setSending(true);
      setError(undefined);
      const r = await book({ minutes, startsAt: chosen, name: text("name"), email: text("email"), note: text("note"), stamp, trap: text(trap) }).catch((): BookResult => ({ ok: false, message: LOST }));
      setSending(false);
      if (r.ok) return setDone(r);
      setError(r.message);
      if (r.taken) {
        setChosen(undefined);
        setAgain((n) => n + 1);
      }
    };
    return (
      <form method="post" onSubmit={send}>
        <h2 className="dk-page__title" tabIndex={-1} ref={heading}>
          {say(chosen, tz, longDay)}, {say(chosen, tz, time)}
        </h2>
        <p className="dk-hint">
          {lengthOf(minutes)}, {tz.replaceAll("_", " ")} time.{" "}
          <button
            type="button"
            className="dk-button dk-button--link"
            onClick={() => {
              setChosen(undefined);
              setError(undefined);
            }}
          >
            Choose another time
          </button>
        </p>
        <div className="dk-field">
          <label className="dk-label" htmlFor="name">
            Your name
          </label>
          <input className="dk-input" id="name" name="name" required maxLength={80} autoComplete="name" />
        </div>
        <div className="dk-field">
          <label className="dk-label" htmlFor="email">
            Your email address
          </label>
          <p className="dk-hint" id="email-hint">
            The invitation goes here.
          </p>
          <input className="dk-input" id="email" name="email" type="email" required maxLength={254} autoComplete="email" aria-describedby="email-hint" />
        </div>
        <div className="dk-field">
          <label className="dk-label" htmlFor="note">
            Anything we should know <span className="dk-optional">(optional)</span>
          </label>
          <textarea className="dk-input" id="note" name="note" rows={3} maxLength={1000} />
        </div>
        <div className="bk-trap" aria-hidden="true">
          <label>
            Leave this empty
            <input name={trap} tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        {error && (
          <p className="dk-error-text" role="alert">
            {error}
          </p>
        )}
        <button className="dk-button" disabled={sending}>
          {sending ? "Booking…" : "Book this time"}
        </button>
      </form>
    );
  }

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
      {page.durations.length > 1 && (
        <div className="dk-field" role="group" aria-labelledby="length">
          <p className="dk-label" id="length">
            How long
          </p>
          <div className="bk-lengths">
            {page.durations.map((m) => (
              <button key={m} type="button" className="bk-pick" aria-pressed={m === minutes} onClick={() => setMinutes(m)}>
                {lengthOf(m)}
              </button>
            ))}
          </div>
        </div>
      )}
      <h2 className="dk-page__title" id="when">
        Choose a time
      </h2>
      <p className="dk-hint">Times are in {tz.replaceAll("_", " ")} time.</p>
      <div className="bk-turn">
        <button type="button" className="dk-button dk-button--secondary" disabled={from <= first} onClick={() => turn(earlier < first ? first : earlier)}>
          Earlier
        </button>
        <button type="button" className="dk-button dk-button--secondary" disabled={later > page.lastDay} onClick={() => turn(later)}>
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
                  <button
                    type="button"
                    className="bk-pick"
                    onClick={() => {
                      setError(undefined);
                      setChosen(t);
                    }}
                  >
                    {say(t, tz, time)}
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
