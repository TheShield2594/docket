"use client";

import { CALENDAR_COLOURS } from "@platform/team/calendar";
import type { TeamCalendarView } from "@platform/team/server";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { saveTeamCalendar } from "../actions";

interface Props {
  calendar?: TeamCalendarView;
  members: { id: string; name: string }[];
  me: string;
}

/** A team calendar's name, colour and people. */
export function TeamCalendarForm(props: Props) {
  // Starts afresh only once one was added. If it couldn't be, everything chosen stays.
  const [made, setMade] = useState(0);
  return <Fields key={made} {...props} onDone={() => !props.calendar && setMade((n) => n + 1)} />;
}
function Fields({ calendar: c, members, me, onDone }: Props & { onDone: () => void }) {
  const [everyone, setEveryone] = useState(c?.everyone ?? false);
  return (
    <ActionForm action={saveTeamCalendar.bind(null, c?.id ?? null)} onDone={onDone} className="fields">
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
