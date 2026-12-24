"use client";

import { ANSWER_LABEL, type Answer } from "@platform/team/calendar";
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

export function ReminderChoice({ id, now, choices }: { id: string; now: string; choices: { value: string; text: string }[] }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  /** Shown while it's saved. If that fails, what's saved is shown again, so the same one can be chosen once more. */
  const [picked, setPicked] = useState<{ value: string; was: string }>();
  const choose = (value: string) => {
    setPicked({ value, was: now });
    start(async () => {
      const failed = (await reach(() => remindMe(id, value)))?.error;
      setError(failed);
      if (failed) setPicked(undefined);
    });
  };
  return (
    <div className="block">
      <h2 id="remind-l">Remind me</h2>
      <select aria-labelledby="remind-l" value={picked?.was === now ? picked.value : now} disabled={pending} onChange={(e) => choose(e.target.value)}>
        {choices.map((c) => (
          <option key={c.value} value={c.value}>
            {c.text}
          </option>
        ))}
      </select>
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
