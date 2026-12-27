"use client";

import { useState } from "react";
import { Plate } from "./plate";

/** A made-up day, as the inbox gathers it from the other apps. */
const DAY = [
  ["Holiday phone cover", "task"],
  ["Email from Priya", "mail"],
  ["Weekly intake, 10:30", "event"],
  ["James replied to you", "message"],
] as const;

/** How much smoke is on the plate with this many things left to do. */
const SMOKE = [0, 0.28, 0.54, 0.78, 1] as const;

export function Opening({ source }: { source: string }) {
  const [done, setDone] = useState<string[]>([]);
  const left = DAY.length - done.length;
  return (
    <div className="w-open">
      <Plate smoke={SMOKE[left]!} clearOf="pitch" />
      <header className="w-top">
        <a href={source}>Source</a>
        <a className="button" href="/sign-in">
          Sign in
        </a>
      </header>
      <p className="w-name">Docket</p>
      <div className="w-pitch" id="pitch">
        <h1>What’s on the docket today?</h1>
        <p>A task, an email, a meeting, a message you haven’t answered. Docket is a collaboration platform that keeps them in one place, along with your notes, files and forms. Use it with a team or by yourself, on a server you control.</p>
        <p className="w-go">
          <a className="button button--primary" href="#install">
            Install Docket
          </a>
          <a href="#apps-h">See the apps</a>
        </p>
      </div>
      <section className="w-record" aria-labelledby="day-h">
        <header>
          <h2 id="day-h">Today</h2>
          <p aria-live="polite">{left ? `${left} left` : "All clear"}</p>
          {done.length > 0 && (
            <button type="button" onClick={() => setDone([])}>
              Start over
            </button>
          )}
        </header>
        {DAY.map(([what, kind]) => (
          <label key={what}>
            <input type="checkbox" className="sr-only" checked={done.includes(what)} onChange={(e) => setDone(e.target.checked ? [...done, what] : done.filter((d) => d !== what))} />
            <span className={done.includes(what) ? "mark mark--done" : "mark"} aria-hidden="true" />
            {what}
            <span className="kind">{kind}</span>
          </label>
        ))}
      </section>
    </div>
  );
}
