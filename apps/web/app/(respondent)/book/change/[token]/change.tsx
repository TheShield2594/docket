"use client";

import { useEffect, useState } from "react";
import type { Times } from "../../[slug]/actions";
import { longDay, LOST, say, TimePicker, time } from "../../[slug]/times";
import type { ChangeResult } from "./actions";

interface Props {
  startsAt: string;
  endsAt: string;
  tz: string;
  state: "booked" | "cancelled" | "over";
  /** The last day it can move to, or null when it can't. */
  lastDay: string | null;
  load(o: { from: string; days: number }): Promise<Times>;
  move(startsAt: string): Promise<ChangeResult>;
  cancel(): Promise<ChangeResult>;
}

export function Change({ startsAt, endsAt, tz: pageTz, state, lastDay, load, move, cancel }: Props) {
  // Known only in the browser, so nothing with a time in it is drawn before that.
  const [tz, setTz] = useState<string>();
  const [doing, setDoing] = useState<"move" | "cancel" | null>(null);
  const [chosen, setChosen] = useState<string>();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [again, setAgain] = useState(0);
  useEffect(() => setTz(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  if (!tz) return <p className="dk-hint">Loading…</p>;

  const send = async (run: () => Promise<ChangeResult>) => {
    setSending(true);
    setError(undefined);
    const r = await run().catch((): ChangeResult => ({ ok: false, message: LOST }));
    setSending(false);
    if (r.ok) return;
    setError(r.message);
    if (r.taken) {
      setChosen(undefined);
      setAgain((n) => n + 1);
    }
  };
  const words = (iso: string) => `${say(iso, tz, longDay)}, ${say(iso, tz, time)}`;
  const back = () => {
    setDoing(null);
    setChosen(undefined);
    setError(undefined);
  };
  return (
    <>
      <p aria-live="polite">
        <strong>
          {words(startsAt)} to {say(endsAt, tz, time)}
        </strong>{" "}
        ({tz.replaceAll("_", " ")} time){state === "cancelled" && ". This booking is cancelled"}
        {state === "over" && ". It has started or is over, so it can't be changed"}.
      </p>
      {error && (
        <p className="dk-error-text" role="alert">
          {error}
        </p>
      )}
      {state === "booked" && !doing && (
        <div className="bk-turn">
          {lastDay ? (
            <button type="button" className="dk-button" onClick={() => setDoing("move")}>
              Choose another time
            </button>
          ) : (
            <p className="dk-hint">The time can&apos;t be changed here any more, but you can cancel.</p>
          )}
          <button type="button" className="dk-button dk-button--secondary" onClick={() => setDoing("cancel")}>
            Cancel the booking
          </button>
        </div>
      )}
      {state === "booked" && doing === "cancel" && (
        <>
          <p>Cancel this booking? The people it&apos;s with are told.</p>
          <div className="bk-turn">
            <button type="button" className="dk-button" disabled={sending} onClick={() => send(cancel)}>
              {sending ? "Cancelling…" : "Yes, cancel it"}
            </button>
            <button type="button" className="dk-button dk-button--secondary" onClick={back}>
              Keep it
            </button>
          </div>
        </>
      )}
      {state === "booked" && doing === "move" && lastDay && (
        <>
          {chosen ? (
            <>
              <p>
                Move it to <strong>{words(chosen)}</strong>?
              </p>
              <div className="bk-turn">
                <button type="button" className="dk-button" disabled={sending} onClick={() => send(() => move(chosen))}>
                  {sending ? "Moving…" : "Move it"}
                </button>
                <button type="button" className="dk-button dk-button--secondary" onClick={() => setChosen(undefined)}>
                  Choose another time
                </button>
              </div>
            </>
          ) : (
            <>
              <TimePicker key={again} pageTz={pageTz} tz={tz} lastDay={lastDay} load={load} onPick={setChosen} />
              <button type="button" className="dk-button dk-button--link" onClick={back}>
                Keep the time I have
              </button>
            </>
          )}
        </>
      )}
    </>
  );
}
