"use client";

import { CALENDAR_COLOURS } from "@platform/team/calendar";
import type { TeamCalendarView } from "@platform/team/server";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { saveTeamCalendar } from "../actions";

/** A team calendar's name, colour and people. */
export function TeamCalendarForm({ calendar: c, members, me }: { calendar?: TeamCalendarView; members: { id: string; name: string }[]; me: string }) {
  const [everyone, setEveryone] = useState(c?.everyone ?? false);
  return (
    <ActionForm action={saveTeamCalendar.bind(null, c?.id ?? null)} reset={!c} className="fields">
      <label>
        Name
        <input name="name" required maxLength={60} defaultValue={c?.name} autoComplete="off" />
      </label>
      <fieldset className="options">
        <legend>Colour</legend>
        {CALENDAR_COLOURS.map((x) => (
          <label key={x} className="check">
            <input type="radio" name="colour" value={x} defaultChecked={x === (c?.colour ?? "teal")} /> <span className={`dot dot--tint is-${x}`} aria-hidden="true" /> {x[0]!.toUpperCase() + x.slice(1)}
          </label>
        ))}
      </fieldset>
      <fieldset className="options">
        <legend>Who can see it</legend>
        <label className="check">
          <input type="radio" name="for" value="some" checked={!everyone} onChange={() => setEveryone(false)} /> Only the people chosen here
        </label>
        <label className="check">
          <input type="radio" name="for" value="everyone" checked={everyone} onChange={() => setEveryone(true)} /> Everyone in the workspace, and whoever joins it
        </label>
      </fieldset>
      {!everyone && (
        <fieldset>
          <legend>People in it</legend>
          {members.map((m) => (
            <label key={m.id} className="check">
              <input type="checkbox" name="member" value={m.id} defaultChecked={c && !c.everyone ? c.members.includes(m.id) : m.id === me} /> {m.name}
            </label>
          ))}
        </fieldset>
      )}
      {c && <p className="note">Anyone you take out no longer sees its events, and is taken off the ones they were asked to.</p>}
      <button>{c ? "Save" : "Add calendar"}</button>
    </ActionForm>
  );
}
