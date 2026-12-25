"use client";

import { useState } from "react";
import { Plate } from "./plate";

/** The stages a response goes through, how much smoke each leaves on the plate, and what the history says. */
const STAGES = [
  { name: "New", shape: "new", smoke: 0.8, did: "" },
  { name: "In review", shape: "stage", smoke: 0.56, did: "Moved from New to In review" },
  { name: "Approved", shape: "decided", smoke: 0.28, did: "Decided: Approved" },
  { name: "Closed", shape: "closed", smoke: 0, did: "Closed" },
] as const;

export function Opening({ source }: { source: string }) {
  const [at, setAt] = useState(0);
  const [assigned, setAssigned] = useState(false);
  const history = [
    ["Respondent", "Submitted"],
    ...(assigned ? [["Maria Okonkwo", "Assigned to James Reyes"]] : []),
    ...STAGES.slice(1, at + 1).map((s) => ["James Reyes", s.did]),
  ];
  // Nothing moves along without somebody's name on it.
  const move = (to: number) => {
    setAt(to);
    if (to) setAssigned(true);
  };
  return (
    <div className="w-open">
      <Plate smoke={assigned ? STAGES[at]!.smoke : 1} clearOf="pitch" />
      <header className="w-top">
        <a href={source}>Source</a>
        <a className="button" href="/sign-in">
          Sign in
        </a>
      </header>
      <p className="w-name">Docket</p>
      <div className="w-pitch" id="pitch">
        <h1>Put someone’s name on every form that comes in</h1>
        <p>Docket is a form builder with a shared list behind it. Each response has an owner, a stage and a history. Your team’s mail, tasks, notes, chat and calendar are in there too, and all of it runs on a server you control.</p>
        <p className="w-go">
          <a className="button button--primary" href="#install">
            Install Docket
          </a>
          <a href="#list-h">See the docket</a>
        </p>
      </div>
      <section className="w-record" aria-label="A sample response">
        <dl>
          <div>
            <dt>Response</dt>
            <dd className="w-ref">J798-82W1</dd>
          </div>
          <div>
            <dt>Form</dt>
            <dd>Household benefits</dd>
          </div>
          <div>
            <dt>Assigned to</dt>
            <dd>
              {assigned ? "James Reyes" : "Nobody"}
              <button type="button" onClick={() => (assigned ? (setAssigned(false), setAt(0)) : setAssigned(true))}>
                {assigned ? "Start over" : "Assign"}
              </button>
            </dd>
          </div>
        </dl>
        <fieldset>
          <legend>Move this sample along</legend>
          {STAGES.map((s, i) => (
            <label key={s.name}>
              <input type="radio" name="stage" className="sr-only" checked={i === at} onChange={() => move(i)} />
              <span className={`ib-shape ib-shape--${s.shape}`} aria-hidden="true" />
              {s.name}
            </label>
          ))}
        </fieldset>
        <ol aria-label="Activity" aria-live="polite">
          {history.map(([who, did]) => (
            <li key={did}>
              <strong>{who}</strong> {did}
            </li>
          ))}
        </ol>
      </section>
    </div>
  );
}
