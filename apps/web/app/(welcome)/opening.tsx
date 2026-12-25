"use client";

import { useState } from "react";
import { Plate } from "./plate";

/** Where a task stands, how much smoke that leaves on the plate, and what its page says about it. */
const STATUSES = [
  { name: "Backlog", mark: "backlog", smoke: 0.8 },
  { name: "To do", mark: "todo", smoke: 0.56 },
  { name: "In progress", mark: "doing", smoke: 0.28 },
  { name: "Done", mark: "done", smoke: 0 },
] as const;

export function Opening({ source }: { source: string }) {
  const [at, setAt] = useState(0);
  const [assigned, setAssigned] = useState(false);
  const history = [
    ["Maria Okonkwo", "added this"],
    ...(assigned ? [["Maria Okonkwo", "assigned it to James Reyes"]] : []),
    ...STATUSES.slice(1, at + 1).map((s, i) => ["James Reyes", `moved it from ${STATUSES[i]!.name} to ${s.name}`]),
  ];
  // Nothing moves along without somebody's name on it.
  const move = (to: number) => {
    setAt(to);
    if (to) setAssigned(true);
  };
  return (
    <div className="w-open">
      <Plate smoke={assigned ? STATUSES[at]!.smoke : 1} clearOf="pitch" />
      <header className="w-top">
        <a href={source}>Source</a>
        <a className="button" href="/sign-in">
          Sign in
        </a>
      </header>
      <p className="w-name">Docket</p>
      <div className="w-pitch" id="pitch">
        <h1>Keep all your work together, on your own server</h1>
        <p>Docket is a collaboration platform. Mail, tasks, notes, files, chat, a calendar and forms are in one place and link to each other. Use it with a team, or by yourself to stay on top of your own work.</p>
        <p className="w-go">
          <a className="button button--primary" href="#install">
            Install Docket
          </a>
          <a href="#apps-h">See the apps</a>
        </p>
      </div>
      <section className="w-record" aria-label="A sample task">
        <dl>
          <div>
            <dt>Task</dt>
            <dd>Agree phone cover</dd>
          </div>
          <div>
            <dt>Due</dt>
            <dd className={STATUSES[at]!.smoke ? "is-late" : undefined}>{STATUSES[at]!.smoke ? "Overdue 24 Dec" : "24 Dec"}</dd>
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
          {STATUSES.map((s, i) => (
            <label key={s.name}>
              <input type="radio" name="status" className="sr-only" checked={i === at} onChange={() => move(i)} />
              <span className={`mark mark--${s.mark}`} aria-hidden="true" />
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
