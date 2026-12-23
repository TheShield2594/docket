"use client";

import type { Member } from "@platform/auth";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { saveEvent } from "./actions";
import { Series, type SeriesValue } from "./series";

interface Value {
  title: string;
  location: string;
  body: string;
  /** Days instead of times for an all-day event. */
  starts: string;
  ends: string;
  attendees: string[];
}
interface Props {
  id: string | null;
  /** For a repeating event, the time being looked at. */
  at?: string | null;
  value: Value;
  allDay?: boolean;
  /** The start and end in full. The times above leave out seconds, and can mean two moments when the clocks go back. */
  exact?: [string, string] | undefined;
  /** Who can see it now. */
  isPrivate?: boolean;
  /** Only whoever made an event can change who sees it. */
  canHide?: boolean;
  /** Left out for a time that was changed on its own, which has the same as the others, and for an event in a connected calendar. */
  series?: SeriesValue | null;
  members: Member[];
  /** The zone the times are in. */
  tz: string;
  /** Mailboxes that can send invitations. */
  boxes: { id: string; address: string }[];
  /** For a new event: connected calendars it could go in too. */
  calendars?: { id: string; name: string; address: string }[];
  /** What the calendar it's in doesn't let us change. */
  fixed?: "all" | "body" | undefined;
}

export function EventForm({ id, at = null, value, allDay = false, exact, isPrivate = false, canHide = true, series = { repeat: null, guests: "", mailbox: null }, members, tz, boxes, calendars = [], fixed }: Props) {
  const [hidden, setHidden] = useState(isPrivate);
  const [calendar, setCalendar] = useState("");
  const still = fixed === "all";
  return (
    <ActionForm action={saveEvent.bind(null, id, at)} className="fields">
      <input type="hidden" name="tz" value={tz} />
      {exact && !allDay && (
        <>
          <input type="hidden" name="startsWas" value={`${value.starts} ${exact[0]}`} />
          <input type="hidden" name="endsWas" value={`${value.ends} ${exact[1]}`} />
        </>
      )}
      {still ? (
        <>
          <input type="hidden" name="title" value={value.title} />
          <input type="hidden" name="starts" value={value.starts} />
          <input type="hidden" name={allDay ? "lastDay" : "ends"} value={value.ends} />
          <input type="hidden" name="location" value={value.location} />
        </>
      ) : (
        <>
          <label>
            Title
            <input name="title" required maxLength={200} defaultValue={value.title} autoFocus={!id} autoComplete="off" />
          </label>
          <div className="fields__row">
            <label>
              {allDay ? "First day" : "Starts"}
              <input name="starts" type={allDay ? "date" : "datetime-local"} required defaultValue={value.starts} />
            </label>
            <label>
              {allDay ? "Last day" : "Ends"}
              <input name={allDay ? "lastDay" : "ends"} type={allDay ? "date" : "datetime-local"} required defaultValue={value.ends} />
            </label>
            <label>
              Place
              <input name="location" maxLength={200} defaultValue={value.location} autoComplete="off" />
            </label>
          </div>
          {!allDay && <p className="note">Times are in {tz.replaceAll("_", " ")}.</p>}
        </>
      )}
      {calendars.length > 0 && (
        <label>
          Keep it in
          <select
            name="calendar"
            value={calendar}
            onChange={(e) => {
              setCalendar(e.target.value);
              // What's in someone's own calendar is their own business until they say otherwise.
              setHidden(!!e.target.value);
            }}
          >
            <option value="">This workspace only</option>
            {calendars.map((c) => (
              <option key={c.id} value={c.id}>
                This workspace and {c.name} Calendar ({c.address})
              </option>
            ))}
          </select>
        </label>
      )}
      {canHide && (
        <fieldset className="options">
          <legend>Who can see it</legend>
          <label className="check">
            <input type="radio" name="visible" value="everyone" checked={!hidden} onChange={() => setHidden(false)} /> Everyone in the workspace
          </label>
          <label className="check">
            <input type="radio" name="visible" value="me" checked={hidden} onChange={() => setHidden(true)} /> Only me
          </label>
        </fieldset>
      )}
      {calendar && <p className="note">Repeating events and guests from outside have to be set up in that calendar.</p>}
      {series && !allDay && (
        // Kept while it's hidden, so looking at another choice doesn't lose what was typed. Disabled, none of it is sent.
        <fieldset disabled={!!calendar} style={{ display: calendar ? "none" : "contents" }}>
          <Series value={series} repeating={at !== null} boxes={boxes} canInvite={!hidden} />
        </fieldset>
      )}
      {!hidden && (
        <fieldset>
          <legend>Who&apos;s coming</legend>
          {members.map((m) => (
            <label key={m.user.id} className="check">
              <input type="checkbox" name="attendee" value={m.user.id} defaultChecked={value.attendees.includes(m.user.id)} /> {m.user.name}
            </label>
          ))}
        </fieldset>
      )}
      {fixed ? <input type="hidden" name="body" value={value.body} /> : <MentionInput name="body" label="Details" showLabel defaultValue={value.body} rows={4} placeholder="Agenda, links. @ links a note or task." attach="staged" />}
      <button className="button--primary">{id ? "Save" : "Create event"}</button>
    </ActionForm>
  );
}
