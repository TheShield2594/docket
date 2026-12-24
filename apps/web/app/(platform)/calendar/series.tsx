"use client";

import type { Repeat } from "@platform/team/repeat";
import { DAY } from "@platform/team/time";
import { useState } from "react";
import Link from "@/components/link";

const UNITS = { "": "", daily: "days", weekly: "weeks", monthly: "months", yearly: "years" };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const NTH = ["first", "second", "third", "fourth", "fifth"];

export interface SeriesValue {
  repeat: Repeat | null;
  /** One address a line. */
  guests: string;
  /** Where invitations already come from. */
  mailbox: string | null;
}

/** What belongs to every time of an event: how it repeats, and who's invited. Changing just one time leaves these out. */
export function Series({ value, starts, repeating, boxes, canInvite }: { value: SeriesValue; /** When the form says it starts, which the choices go by. */ starts: string; repeating: boolean; boxes: { id: string; address: string }[]; canInvite: boolean }) {
  const [scope, setScope] = useState(repeating ? "this" : "all");
  const [freq, setFreq] = useState<Repeat["freq"] | "">(value.repeat?.freq ?? "");
  const [stops, setStops] = useState(value.repeat ? (value.repeat.count ? "count" : value.repeat.until ? "until" : "never") : "never");
  const [days, setDays] = useState(value.repeat?.days);
  const day = new Date(`${starts.slice(0, 10)}T00:00:00Z`);
  const known = !Number.isNaN(day.getTime());
  const weekday = known ? (day.getUTCDay() + 6) % 7 : 0;
  const name = known ? new Intl.DateTimeFormat("en-GB", { weekday: "long", timeZone: "UTC" }).format(day) : "";
  const nth = known ? Math.ceil(day.getUTCDate() / 7) : 1;
  const isLast = known && new Date(day.getTime() + 7 * DAY).getUTCMonth() !== day.getUTCMonth();
  const [inviting, setInviting] = useState(!!value.guests);
  return (
    <>
      {repeating && (
        <fieldset className="options">
          <legend>What to change</legend>
          {(["this", "following", "all"] as const).map((x) => (
            <label key={x} className="check">
              <input type="radio" name="scope" value={x} checked={scope === x} onChange={() => setScope(x)} /> {{ this: "This time only", following: "This and later times", all: "All times" }[x]}
            </label>
          ))}
        </fieldset>
      )}
      {/* Kept while it's hidden, so looking at another choice doesn't lose what was typed. Disabled, none of it is sent. */}
      <fieldset disabled={scope === "this"} style={scope === "this" ? { display: "none" } : undefined}>
          <div className="fields__row">
            <label>
              Repeats
              <select name="repeat" value={freq} onChange={(e) => setFreq(e.target.value as typeof freq)}>
                <option value="">Doesn&apos;t repeat</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
                <option value="monthly">Monthly</option>
                <option value="yearly">Yearly</option>
              </select>
            </label>
            {freq && (
              <>
                <label>
                  Every how many {UNITS[freq]}
                  <input name="every" type="number" min={1} max={99} required defaultValue={value.repeat?.every ?? 1} />
                </label>
                <label>
                  Stops
                  <select name="stops" value={stops} onChange={(e) => setStops(e.target.value)}>
                    <option value="never">Never</option>
                    <option value="until">On a day</option>
                    <option value="count">After a number of times</option>
                  </select>
                </label>
                {stops === "until" ? (
                  <label>
                    Last day
                    <input name="until" type="date" required defaultValue={value.repeat?.until} />
                  </label>
                ) : (
                  stops === "count" && (
                    <label>
                      Times
                      <input name="count" type="number" min={1} max={730} required defaultValue={value.repeat?.count ?? 10} />
                    </label>
                  )
                )}
                {freq === "monthly" && known && (
                  <label>
                    On
                    <select name="on" defaultValue={value.repeat?.on ?? ""}>
                      <option value="">Day {day.getUTCDate()} of the month</option>
                      {(nth < 5 || value.repeat?.on === "weekday") && (
                        <option value="weekday">
                          The {NTH[nth - 1]} {name}
                        </option>
                      )}
                      {(isLast || value.repeat?.on === "last") && <option value="last">The last {name}</option>}
                    </select>
                  </label>
                )}
              </>
            )}
          </div>
          {freq === "weekly" && (
            <fieldset className="options days">
              <legend>On</legend>
              {DAYS.map((d, i) => (
                <label key={d} className="check">
                  <input type="checkbox" name="weekday" value={i} checked={days?.length ? days.includes(i) : i === weekday} onChange={(e) => setDays(e.target.checked ? [...(days?.length ? days : [weekday]), i] : (days?.length ? days : [weekday]).filter((x) => x !== i))} /> {d}
                </label>
              ))}
            </fieldset>
          )}
          {repeating && <p className="note">Times you changed or deleted on their own stay that way, unless the event no longer happens then.</p>}
          {boxes.length === 0 && !value.guests ? (
            <p className="note">
              To invite people outside the workspace, <Link href="/mail/settings">connect a mailbox</Link> first.
            </p>
          ) : (
            <fieldset disabled={!canInvite && !value.guests} style={{ display: !canInvite && !value.guests ? "none" : "contents" }}>
              <label>
                Guests from outside
                <textarea name="guests" rows={2} defaultValue={value.guests} onChange={(e) => setInviting(!!e.target.value.trim())} aria-describedby="guests-note" placeholder="priya@example.org" />
              </label>
              {inviting &&
                (value.mailbox ? null : (
                  <label>
                    Invite from
                    <select name="mailbox" required>
                      {boxes.map((b) => (
                        <option key={b.id} value={b.id}>
                          {b.address}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              <p className="note" id="guests-note">
                One address a line. Guests get the title, time, place and details by mail{value.mailbox ? `, from ${boxes.find((b) => b.id === value.mailbox)?.address ?? "the same mailbox as before"}` : ""}. Their answers show here.
              </p>
            </fieldset>
          )}
      </fieldset>
    </>
  );
}
