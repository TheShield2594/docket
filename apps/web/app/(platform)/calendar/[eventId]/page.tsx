import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton } from "@/components/forms";
import { Linked } from "@/components/record";
import { Rich } from "@/components/rich";
import { Seen } from "@/components/shell";
import { dayOf, fullDate, localInput, timeOnly } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { deleteEvent } from "../actions";
import { EventForm } from "../form";

type Props = { params: Promise<{ eventId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().events.get(await requireSession(), (await params).eventId))).event.title };
}

export default async function EventPage({ params }: Props) {
  const session = await requireSession();
  const { eventId: id } = await params;
  const [{ event: e, linked }, tz] = await Promise.all([orNotFound(team().events.get(session, id)), timeZone()]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const sameDay = dayOf(e.startsAt, tz) === dayOf(e.endsAt, tz);
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "event", id }])} on={id} />
      <p className="crumb">
        <Link href={`/calendar?month=${dayOf(e.startsAt, tz).slice(0, 7)}`} data-hotkey="u">
          Calendar
        </Link>
      </p>
      <h1>{e.title}</h1>
      <div className="record">
        <div className="record__main">
          <dl className="facts">
            <div>
              <dt>When</dt>
              <dd>
                {fullDate(e.startsAt, tz)} to {sameDay ? timeOnly(e.endsAt, tz) : fullDate(e.endsAt, tz)}
              </dd>
            </div>
            {e.location && (
              <div>
                <dt>Where</dt>
                <dd>{e.location}</dd>
              </div>
            )}
            <div>
              <dt>Who</dt>
              <dd>{e.attendees.map((a) => members.find((m) => m.user.id === a)?.user.name ?? "Former member").join(", ") || "Nobody yet"}</dd>
            </div>
          </dl>
          {e.body && <Rich text={e.body} />}
          {role !== "viewer" && (
            <details className="edit">
              <summary>Edit event</summary>
              <EventForm id={id} tz={tz} members={members} value={{ title: e.title, location: e.location, body: e.body, starts: localInput(e.startsAt, tz), ends: localInput(e.endsAt, tz), attendees: e.attendees }} />
            </details>
          )}
        </div>
        <aside className="record__side" aria-label="Details">
          <Linked items={linked} />
          {(role === "admin" || (role === "editor" && e.createdBy === session.user.id)) && (
            <ActionButton action={deleteEvent.bind(null, id)} className="quiet danger" confirm="Delete this event for everyone?">
              Delete event
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
