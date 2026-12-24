"use client";

import type { PublicPage } from "@platform/team/server";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { BookRequest, BookResult, Times } from "./actions";
import { longDay, LOST, say, time, TimePicker } from "./times";

interface Props {
  page: PublicPage;
  stamp: string;
  trap: string;
  load(o: { minutes: number; from: string; days: number }): Promise<Times>;
  book(r: BookRequest): Promise<BookResult>;
}

const lengthOf = (m: number) => (m % 60 ? `${m} minutes` : m === 60 ? "1 hour" : `${m / 60} hours`);

export function Booking({ page, stamp, trap, load, book }: Props) {
  // Known only in the browser, so nothing with a time in it is drawn before that.
  const [tz, setTz] = useState<string>();
  const [minutes, setMinutes] = useState(page.durations[0]!);
  const [error, setError] = useState<string>();
  const [chosen, setChosen] = useState<string>();
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState<Extract<BookResult, { ok: true }>>();
  const heading = useRef<HTMLHeadingElement>(null);
  const [again, setAgain] = useState(0);
  /** Where they were in the days, and what they've written, for when they choose another time. */
  const [from, setFrom] = useState<string>();
  const [written, setWritten] = useState<Record<string, string>>({});

  useEffect(() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone), []);

  useEffect(() => {
    if (chosen || done) heading.current?.focus();
  }, [chosen, done]);

  if (!tz) return <p className="dk-hint">Loading times…</p>;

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
        <p>An invitation is on its way to your email, to add to your calendar. It has a link to change the time or cancel.</p>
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
      const r = await book({ minutes, startsAt: chosen, name: text("name"), email: text("email"), note: text("note"), answers: page.questions.map((_, i) => text(`q${i}`)), asked: page.questions.map((q) => q.question), stamp, trap: text(trap) }).catch((): BookResult => ({ ok: false, message: LOST }));
      setSending(false);
      if (r.ok) return setDone(r);
      setError(r.message);
      if (r.taken) {
        setChosen(undefined);
        setAgain((n) => n + 1);
      }
    };
    return (
      <form
        method="post"
        onSubmit={send}
        onChange={(e) => {
          const { name, value } = e.target as unknown as HTMLInputElement;
          setWritten((w) => ({ ...w, [name]: value }));
        }}
      >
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
          <input className="dk-input" id="name" name="name" defaultValue={written.name} required maxLength={80} autoComplete="name" />
        </div>
        <div className="dk-field">
          <label className="dk-label" htmlFor="email">
            Your email address
          </label>
          <p className="dk-hint" id="email-hint">
            The invitation goes here.
          </p>
          <input className="dk-input" id="email" name="email" type="email" defaultValue={written.email} required maxLength={254} autoComplete="email" aria-describedby="email-hint" />
        </div>
        {page.questions.map((q, i) => (
          <div key={i} className="dk-field">
            <label className="dk-label" htmlFor={`q${i}`}>
              {q.question} {!q.needed && <span className="dk-optional">(optional)</span>}
            </label>
            <textarea className="dk-input" id={`q${i}`} name={`q${i}`} defaultValue={written[`q${i}`]} rows={2} maxLength={1000} required={q.needed} />
          </div>
        ))}
        <div className="dk-field">
          <label className="dk-label" htmlFor="note">
            Anything we should know <span className="dk-optional">(optional)</span>
          </label>
          <textarea className="dk-input" id="note" name="note" defaultValue={written.note} rows={3} maxLength={1000} />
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

  return (
    <>
      {page.durations.length > 1 && (
        <div className="dk-field" role="group" aria-labelledby="length">
          <p className="dk-label" id="length">
            How long
          </p>
          <div className="bk-lengths">
            {page.durations.map((m) => (
              <button key={m} type="button" className="bk-pick" aria-pressed={m === minutes} onClick={() => {
                  setMinutes(m);
                  setFrom(undefined);
                }}>
                {lengthOf(m)}
              </button>
            ))}
          </div>
        </div>
      )}
      {error && (
        <p className="dk-error-text" role="alert">
          {error}
        </p>
      )}
      <TimePicker
        key={`${minutes} ${again}`}
        pageTz={page.tz}
        tz={tz}
        lastDay={page.lastDay}
        start={from}
        load={(o) => load({ ...o, minutes })}
        onPick={(t, at) => {
          setError(undefined);
          setChosen(t);
          setFrom(at);
        }}
      />
    </>
  );
}
