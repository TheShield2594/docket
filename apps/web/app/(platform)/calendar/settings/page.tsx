import { CALENDAR_COLOURS, REMINDERS, remindText } from "@platform/team/calendar";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { SettingsFrame } from "@/components/settings-frame";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { Flash } from "../../flash";
import { connectCalendar, disconnectCalendar, reconnectCalendar, removeTeamCalendar, removeTemplate, saveSettings, setUpCalendar, showTeamCalendar, syncCalendars } from "../actions";
import { OtherCalendars } from "./others";
import { TeamCalendarForm } from "./team";

export const metadata: Metadata = { title: "Calendar settings" };

export default async function CalendarSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { connected, problem } = await searchParams;
  const [calendars, tz, own, teams, templates] = await Promise.all([orNotFound(team().calendars.list(session)), timeZone(), team().events.settings(session), team().teamCalendars.list(session), team().events.templates(session)]);
  const clock = await hourClock();
  const members = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
  const nameOf = (id: string) => members.find((m) => m.id === id)?.name ?? "someone who left";
  // Each account, with its other calendars after it.
  const listed = calendars.filter((c) => !c.accountId).flatMap((c) => [c, ...calendars.filter((o) => o.accountId === c.id)]);
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const canEdit = role !== "viewer";
  const providers = team().calendars.providers();
  return (
    <SettingsFrame current="/calendar/settings" className="connected">
      <p className="crumb">
        <Link href="/calendar" data-hotkey="u">
          Calendar
        </Link>
      </p>
      <h1>Calendar settings</h1>
      <Flash notice={connected && "Connected. Your events arrive within a minute or so."} error={problem} />
      <section aria-labelledby="own-h">
        <h2 id="own-h">Reminders and privacy</h2>
        <ActionForm action={saveSettings} className="fields" key={JSON.stringify(own)}>
          <label>
            Remind me of events
            <select name="remind" defaultValue={own.remind ?? "none"}>
              <option value="none">{remindText(null)}</option>
              {REMINDERS.map((m) => (
                <option key={m} value={m}>
                  {remindText(m)}
                </option>
              ))}
            </select>
          </label>
          <p className="note">
            Reminders show in your inbox, and on your devices if <Link href="/inbox/settings">notifications</Link> are on for events. You can choose another time on each event.
          </p>
          <label className="check">
            <input type="checkbox" name="remindSynced" defaultChecked={own.remindSynced} /> Remind me of events from my connected calendars too
          </label>
          <label className="check">
            <input type="checkbox" name="shareBusy" defaultChecked={own.shareBusy} /> Count my private events when colleagues look for a time
          </label>
          <p className="note">They only see that you&apos;re busy, never what with.</p>
          {team().events.linksCalls && (
            <>
              <input type="hidden" name="callsOffered" value="1" />
              <label className="check">
                <input type="checkbox" name="callLinks" defaultChecked={own.callLinks} /> Add a link to a call to events I make
              </label>
            </>
          )}
          <button>Save</button>
        </ActionForm>
      </section>
      <section aria-labelledby="team-h">
        <h2 id="team-h">Team calendars</h2>
        <p className="note">Events for some of the team, in a colour of their own. Only the people in a calendar see its events. To add one to it, choose the calendar under “Who can see it”.</p>
        {teams.length > 0 && (
          <ul className="rows">
            {teams.map((c) => (
              <li key={c.id} className="row">
                <span className="row__main">
                  <span className="row__line">
                    <span className={`dot dot--tint is-${c.colour}`} aria-hidden="true" /> <strong>{c.name}</strong>
                  </span>
                  <span className="row__sub">{c.everyone ? "Everyone in the workspace" : new Intl.ListFormat("en-GB").format(c.members.map(nameOf))}</span>
                  {canEdit && (
                    <details className="edit">
                      <summary>Change</summary>
                      <TeamCalendarForm calendar={c} members={members} me={session.user.id} key={JSON.stringify(c)} />
                    </details>
                  )}
                </span>
                <ActionButton action={showTeamCalendar.bind(null, c.id, !c.shown)} className="quiet" aria-label={`${c.shown ? "Hide" : "Show"} ${c.name} in my calendar`}>
                  {c.shown ? "Hide from my view" : "Show in my view"}
                </ActionButton>
                {(role === "admin" || (canEdit && c.createdBy === session.user.id)) && (
                  <ActionButton action={removeTeamCalendar.bind(null, c.id)} className="quiet danger" aria-label={`Delete ${c.name}`} confirm={`Delete “${c.name}” and its past events, for everyone in it? Files added to them go back to whoever added them.`}>
                    Delete
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
        )}
        {canEdit && (
          <details className="edit">
            <summary>Add a team calendar</summary>
            <TeamCalendarForm members={members} me={session.user.id} />
          </details>
        )}
      </section>
      {templates.length > 0 && (
        <section aria-labelledby="tpl-h">
          <h2 id="tpl-h">Templates</h2>
          <ul className="rows">
            {templates.map((t) => (
              <li key={t.id} className="row">
                <Link href={`/calendar/new?template=${t.id}`} className="row__main">
                  <span className="row__line">{t.name}</span>
                  <span className="row__sub">{t.event.title}</span>
                </Link>
                <ActionButton action={removeTemplate.bind(null, t.id)} className="quiet danger" aria-label={`Remove the template ${t.name}`}>
                  Remove
                </ActionButton>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section aria-labelledby="cal-h">
      <h2 id="cal-h">Connected calendars</h2>
      {calendars.length === 0 && <p>None yet.</p>}
      {calendars.length > 0 && (
        <>
          <ul className="rows">
            {listed.map((c) => (
              <li key={c.id} className="row">
                <span className="row__main">
                  <span className="row__line">
                    <span className={`dot dot--tint is-${c.colour}`} aria-hidden="true" /> <strong>{c.title || `${c.name} Calendar`}</strong> · {c.address}
                  </span>
                  <span className="row__sub">{c.lastSyncAt ? `Last synced ${fullDate(c.lastSyncAt, tz, clock)}` : "Not synced yet"}</span>
                  {c.lastError && <span className="form-error">{c.lastError}</span>}
                  <details className="edit">
                    <summary>How it shows</summary>
                    <ActionForm action={setUpCalendar.bind(null, c.id)} className="fields" key={`${c.colour} ${c.shown} ${c.busy} ${c.takesBookings}`}>
                      <fieldset className="options">
                        <legend>Colour</legend>
                        {CALENDAR_COLOURS.map((x) => (
                          <label key={x} className="check">
                            <input type="radio" name="colour" value={x} defaultChecked={x === c.colour} /> <span className={`dot dot--tint is-${x}`} aria-hidden="true" /> {x[0]!.toUpperCase() + x.slice(1)}
                          </label>
                        ))}
                      </fieldset>
                      <label className="check">
                        <input type="checkbox" name="shown" defaultChecked={c.shown} /> Show its events in my calendar here
                      </label>
                      <label className="check">
                        <input type="checkbox" name="busy" defaultChecked={c.busy} /> Its events make me busy, so nobody can book me then
                      </label>
                      {!c.readOnly && (
                        <label className="check">
                          <input type="checkbox" name="takesBookings" defaultChecked={c.takesBookings} /> Copy my bookings to it
                        </label>
                      )}
                      <button>Save</button>
                    </ActionForm>
                  </details>
                  {canEdit && !c.accountId && !c.signedOut && <OtherCalendars id={c.id} />}
                </span>
                {canEdit && (
                  <>
                    {!c.accountId && <ActionButton action={reconnectCalendar.bind(null, c.id)} className={c.signedOut ? undefined : "quiet"} aria-label={`Connect again: ${c.name}, ${c.address}`}>
                      Connect again
                    </ActionButton>}
                    <ActionButton
                      action={disconnectCalendar.bind(null, c.id)}
                      className="quiet danger"
                      aria-label={`${c.accountId ? "Remove" : "Disconnect"} ${c.title || c.name}, ${c.address}`}
                      confirm={`${c.accountId ? `Remove ${c.title}?` : `Disconnect ${c.address}? Its sign-in is deleted from here, and its other calendars go too.`} Events only you can see are removed from here. Events you shared, and any that never reached ${c.name}, stay as ordinary events. What's in ${c.name} Calendar stays there.`}
                    >
                      {c.accountId ? "Remove" : "Disconnect"}
                    </ActionButton>
                  </>
                )}
              </li>
            ))}
          </ul>
          <div className="inline">
            <ActionButton action={syncCalendars}>Sync now</ActionButton>
          </div>
        </>
      )}
      </section>
      {canEdit && (
        <section aria-labelledby="add-h">
          <h2 id="add-h">Connect a calendar</h2>
          {providers.length ? (
            <div className="inline">
              {providers.map((p) => (
                <ActionButton key={p.id} action={connectCalendar.bind(null, p.id)}>
                  Continue to {p.name}
                </ActionButton>
              ))}
            </div>
          ) : (
            <p>Connecting calendars isn&apos;t set up on this server. Whoever runs it can turn it on for Google and Outlook.</p>
          )}
        </section>
      )}
      <section aria-labelledby="how-h">
        <h2 id="how-h">How it works</h2>
        <ul className="plain">
          <li>Only you can see events from your calendar, until you share one.</li>
          <li>Changes go both ways, usually within a couple of minutes. If the same thing was changed in both places, your calendar&apos;s version is kept.</li>
          <li>Your main calendar is synced, from 30 days ago to a year ahead. You can add others from the same account.</li>
          <li>Each time of a repeating event is its own event here. Changing one doesn&apos;t change the others, unless you choose “Change every time”.</li>
          <li>Events marked as free there, and invitations you&apos;ve said no to, don&apos;t make you busy.</li>
          <li>If you change or delete an event that has guests, Google or Outlook may tell them.</li>
        </ul>
      </section>
    </SettingsFrame>
  );
}
