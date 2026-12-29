"use client";

import type { Member } from "@platform/auth";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { fromLocal, localInput } from "@/lib/dates";
import { saveEvent } from "./actions";
import { People } from "./people";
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
  /** Whether it can be switched between all day and a time. */
  canSwitch?: boolean;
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
  /** The team calendars this person is in, and the one it's in now. */
  teams?: { id: string; name: string; everyone: boolean; members: string[] }[];
  team?: string | null;
  category?: string;
  /** Those used already, to choose from. */
  categories?: string[];
  /** For a new event: whether it starts out with a link to its call. Left out where that can't be offered. */
  callLink?: boolean | undefined;
}

export function EventForm({ id, at = null, value, allDay: wasAllDay = false, canSwitch = false, exact, isPrivate = false, canHide = true, series = { repeat: null, guests: "", mailbox: null }, members, tz, boxes, calendars = [], fixed, teams = [], team = null, category = "", categories = [], callLink }: Props) {
  /** `everyone`, `me`, or `team:` and which. */
  const [seenBy, setSeenBy] = useState(isPrivate ? "me" : team ? `team:${team}` : "everyone");
  const hidden = seenBy === "me";
  const group = teams.find((t) => `team:${t.id}` === seenBy);
  // Nobody else could see it, so they can't be asked.
  const askable = group && !group.everyone ? members.filter((m) => group.members.includes(m.user.id)) : members;
  const [calendar, setCalendar] = useState("");
  const still = fixed === "all";
  const [allDay, setAllDay] = useState(wasAllDay);
  const [when, setWhen] = useState({ starts: value.starts, ends: value.ends });
  /** The end goes along, so it stays as long as it was. */
  const begin = (starts: string) => {
    const at = (x: string) => Date.parse(x.length > 10 ? `${x}Z` : x);
    const by = at(starts) - at(when.starts);
    setWhen({ starts, ends: Number.isNaN(by) || Number.isNaN(at(when.ends)) ? when.ends : new Date(at(when.ends) + by).toISOString().slice(0, when.ends.length) });
  };
  /** A free time that was found was looked at for as long as the event really lasts, which isn't what the clock says when it changes in between. */
  const pick = (starts: string) => {
    const at = (x: string) => fromLocal(x, tz).getTime();
    setWhen({ starts, ends: localInput(new Date(at(starts) + at(when.ends) - at(when.starts)), tz) });
  };
  const switchDays = (on: boolean) => {
    setAllDay(on);
    const [a, b] = [when.starts.slice(0, 10), when.ends.slice(0, 10)];
    setWhen(on ? { starts: a, ends: b } : { starts: `${a}T09:00`, ends: `${b}T10:00` });
  };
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
          {canSwitch && (
            <label className="check">
              <input type="checkbox" checked={allDay} onChange={(e) => switchDays(e.target.checked)} /> All day
            </label>
          )}
          <div className="fields__row">
            <label>
              {allDay ? "First day" : "Starts"}
              <input name="starts" type={allDay ? "date" : "datetime-local"} required value={when.starts} onChange={(e) => begin(e.target.value)} />
            </label>
            <label>
              {allDay ? "Last day" : "Ends"}
              <input name={allDay ? "lastDay" : "ends"} type={allDay ? "date" : "datetime-local"} required value={when.ends} onChange={(e) => setWhen({ ...when, ends: e.target.value })} />
            </label>
            <label>
              Place
              <input name="location" maxLength={200} defaultValue={value.location} autoComplete="off" />
            </label>
          </div>
          <label>
            Category
            <input name="category" list="categories" maxLength={40} defaultValue={category} placeholder="None" autoComplete="off" />
            <datalist id="categories">
              {categories.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          {callLink !== undefined && !allDay && (
            <label className="check">
              <input type="checkbox" name="callLink" defaultChecked={callLink} /> Add a link to a call here
            </label>
          )}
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
              setSeenBy(e.target.value ? "me" : "everyone");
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
            <input type="radio" name="visible" value="everyone" checked={seenBy === "everyone"} onChange={() => setSeenBy("everyone")} /> Everyone in the workspace
          </label>
          {!calendar &&
            teams.map((t) => (
              <label key={t.id} className="check">
                <input type="radio" name="visible" value={`team:${t.id}`} checked={group === t} onChange={() => setSeenBy(`team:${t.id}`)} /> {t.name}, a calendar for {t.everyone ? "everyone" : t.members.length === 1 ? "1 person" : `${t.members.length} people`}
              </label>
            ))}
          <label className="check">
            <input type="radio" name="visible" value="me" checked={hidden} onChange={() => setSeenBy("me")} /> Only me
          </label>
        </fieldset>
      )}
      {calendar && <p className="note">Repeating events and guests from outside have to be set up in that calendar.</p>}
      {series && (
        // Kept while it's hidden, so looking at another choice doesn't lose what was typed. Disabled, none of it is sent.
        <fieldset disabled={!!calendar} style={{ display: calendar ? "none" : "contents" }}>
          <Series value={series} starts={when.starts} repeating={at !== null} boxes={boxes} canInvite={!hidden && !allDay} />
        </fieldset>
      )}
      {!hidden && (
        <People members={askable.map((m) => ({ id: m.user.id, name: m.user.name }))} chosen={value.attendees} when={allDay || still ? null : when} tz={tz} except={id ?? undefined} onPick={pick} />
      )}
      {fixed ? <input type="hidden" name="body" value={value.body} /> : <MentionInput name="body" label="Details" showLabel defaultValue={value.body} rows={4} placeholder="Agenda, links. @ links a note or task." attach="staged" />}
      <button className="button--primary">{id ? "Save" : "Create event"}</button>
    </ActionForm>
  );
}
