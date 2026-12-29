"use client";

import { ANSWER_LABEL, MOST_REMINDERS, REMINDERS, remindText, type Answer } from "@platform/team/calendar";
import { useState, useTransition } from "react";
import { reach } from "@/components/forms";
import { remindMe } from "../actions";

type Result = { error?: string } | void;

/** Yes, maybe or no. `now` is null until they've said. */
export function AnswerChoice({ now, repeating, answer }: { now: Answer | null; repeating: boolean; answer: (status: Answer, all: boolean) => Promise<Result> }) {
  const [pending, start] = useTransition();
  const [all, setAll] = useState(false);
  const [error, setError] = useState<string>();
  return (
    <div className={now ? "coming" : "coming is-new"}>
      <span id="coming-l">Are you coming?</span>
      <div className="inline" role="group" aria-labelledby="coming-l">
        {(Object.keys(ANSWER_LABEL) as Answer[]).map((a) => (
          <button key={a} type="button" disabled={pending} aria-pressed={a === now} onClick={() => start(async () => setError((await reach(() => answer(a, all)))?.error))}>
            {ANSWER_LABEL[a]}
          </button>
        ))}
      </div>
      {repeating && (
        <label className="check">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Every time
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** When to be reminded of an event. As usual, or at up to so many times of its own. */
export function ReminderChoice({ id, now, usual }: { id: string; /** Null for as usual, and empty for none. */ now: number[] | null; usual: number | null }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const choose = (minutes: number[] | "usual") => start(async () => setError((await reach(() => remindMe(id, minutes)))?.error));
  const all = [...(now ?? [])].sort((a, b) => b - a);
  const left = REMINDERS.filter((m) => !all.includes(m));
  return (
    <div className="block">
      <h2 id="remind-l">Remind me</h2>
      {all.length === 0 && <p className="note">{now ? "No reminder." : `As usual: ${remindText(usual).toLowerCase()}.`}</p>}
      {all.length > 0 && (
        <ul className="plain reminders">
          {all.map((m) => (
            <li key={m}>
              {remindText(m)}{" "}
              <button type="button" className="quiet" disabled={pending} aria-label={`Remove: ${remindText(m)}`} onClick={() => choose(all.filter((x) => x !== m))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
      <div className="stack">
        {all.length < MOST_REMINDERS && (
          <select aria-label={all.length ? "Add another reminder" : "Choose a reminder"} value="" disabled={pending} onChange={(e) => choose([...all, Number(e.target.value)])}>
            <option value="" disabled>
              {all.length ? "Add another…" : "Choose…"}
            </option>
            {left.map((m) => (
              <option key={m} value={m}>
                {remindText(m)}
              </option>
            ))}
          </select>
        )}
        {now !== null && (
          <button type="button" className="quiet" disabled={pending} onClick={() => choose("usual")}>
            As usual ({remindText(usual).toLowerCase()})
          </button>
        )}
        {(now === null ? usual !== null : all.length > 0) && (
          <button type="button" className="quiet" disabled={pending} onClick={() => choose([])}>
            No reminder
          </button>
        )}
      </div>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
