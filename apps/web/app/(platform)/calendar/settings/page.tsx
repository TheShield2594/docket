import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton } from "@/components/forms";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Flash } from "../../flash";
import { connectCalendar, disconnectCalendar, reconnectCalendar, syncCalendars } from "../actions";

export const metadata: Metadata = { title: "Connected calendars" };

export default async function CalendarSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { connected, problem } = await searchParams;
  const [calendars, tz] = await Promise.all([orNotFound(team().calendars.list(session)), timeZone()]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const providers = team().calendars.providers();
  return (
    <div className="page page--narrow connected">
      <p className="crumb">
        <Link href="/calendar" data-hotkey="u">
          Calendar
        </Link>
      </p>
      <h1>Connected calendars</h1>
      <Flash notice={connected && "Connected. Your events arrive within a minute or so."} error={problem} />
      {calendars.length > 0 && (
        <>
          <ul className="rows">
            {calendars.map((c) => (
              <li key={c.id} className="row">
                <span className="row__main">
                  <span className="row__line">
                    <strong>{c.name} Calendar</strong> · {c.address}
                  </span>
                  <span className="row__sub">{c.lastSyncAt ? `Last synced ${fullDate(c.lastSyncAt, tz)}` : "Not synced yet"}</span>
                  {c.lastError && <span className="form-error">{c.lastError}</span>}
                </span>
                {canEdit && (
                  <>
                    <ActionButton action={reconnectCalendar.bind(null, c.id)} className={c.signedOut ? undefined : "quiet"} aria-label={`Connect again: ${c.name}, ${c.address}`}>
                      Connect again
                    </ActionButton>
                    <ActionButton
                      action={disconnectCalendar.bind(null, c.id)}
                      className="quiet danger"
                      aria-label={`Disconnect ${c.name}, ${c.address}`}
                      confirm={`Disconnect ${c.address}? Its sign-in is deleted from here. Events only you can see are removed from here. Events you shared, and any that never reached ${c.name}, stay as ordinary events. What's in ${c.name} Calendar stays there.`}
                    >
                      Disconnect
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
          <li>Your main calendar is synced, from 30 days ago to a year ahead. Other calendars in the account aren&apos;t.</li>
          <li>Each time of a repeating event is its own event here. Changing one doesn&apos;t change the others.</li>
          <li>If you change or delete an event that has guests, Google or Outlook may tell them.</li>
        </ul>
      </section>
    </div>
  );
}
