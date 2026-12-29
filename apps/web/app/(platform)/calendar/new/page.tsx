import { mentionToken } from "@platform/team/text";
import type { Metadata } from "next";
import { fromRule, rezone, toRule, type Repeat } from "@platform/team/repeat";
import Link from "@/components/link";
import { addDays, dayOf, fromLocal, localInput } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { EventForm } from "../form";
import type { SeriesValue } from "../series";

export const metadata: Metadata = { title: "New event" };

/** A repeat passed on from the quick line. It's only a start: the form shows it and saving checks it. */
function repeatIn(json: string | undefined): Repeat | null {
  if (!json) return null;
  try {
    return fromRule(toRule(JSON.parse(json) as Repeat, "UTC", new Date()), "UTC");
  } catch {
    return null;
  }
}

export default async function NewEvent({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const tz = await timeZone();
  const q = await searchParams;
  const { day, starts, ends, title = "", task: taskId } = q;
  const isTime = (x: string | undefined): x is string => x !== undefined && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x);
  // Time for a task starts as only this person's.
  const task = taskId ? (await orNotFound(team().tasks.get(session, taskId))).task : null;
  // Another event, or a template of one, to start from. Neither is changed.
  const [templates, teams, categories] = await Promise.all([team().events.templates(session), team().teamCalendars.list(session), team().events.categories(session)]);
  const copied = q.from ? await orNotFound(team().events.get(session, q.from, q.at ? new Date(q.at) : undefined)) : null;
  const template = templates.find((t) => t.id === q.template)?.event;
  // The next full hour, on the chosen day.
  const hour = 3_600_000;
  const start = new Date(Math.ceil(Date.now() / hour) * hour);
  const [a, b] = [localInput(start, tz), localInput(new Date(start.getTime() + hour), tz)];
  const chosen = day && /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : null;
  const on = (v: string) => (chosen && chosen !== dayOf(start, tz) ? `${chosen}T${v === a ? "09:00" : "10:00"}` : v);
  let [from, to] = isTime(starts) && isTime(ends) ? [starts, ends] : [on(a), on(b)];
  let allDay = q.allDay === "1";
  let value = { title: task?.title ?? title.slice(0, 200), location: (q.location ?? "").slice(0, 200), body: task ? mentionToken({ kind: "task", id: task.id, label: task.title }) : "", attendees: q.who ? q.who.split(",") : [session.user.id] };
  let series: SeriesValue = { repeat: repeatIn(q.repeat), guests: (q.guests ?? "").split(",").join("\n"), mailbox: null };
  let [isPrivate, inTeam, category] = [task !== null, null as string | null, ""];
  if (copied) {
    const e = copied.event;
    allDay = e.allDay;
    [from, to] = [localInput(e.startsAt, allDay ? "UTC" : tz), localInput(e.endsAt, allDay ? "UTC" : tz)];
    value = { title: e.title, location: e.location, body: e.body, attendees: e.attendees };
    series = { repeat: copied.series && rezone(copied.series.repeat, e.startsAt, copied.series.tz, allDay ? "UTC" : tz), guests: copied.guests.map((g) => g.email).join("\n"), mailbox: null };
    [isPrivate, inTeam, category] = [e.ownerId !== null, e.teamCalendarId, e.category];
  } else if (template) {
    allDay = template.allDay;
    const first = chosen ?? dayOf(new Date(), tz);
    const begins = fromLocal(`${first}T${template.time}`, allDay ? "UTC" : tz);
    [from, to] = [localInput(begins, allDay ? "UTC" : tz), localInput(new Date(begins.getTime() + template.minutes * 60_000), allDay ? "UTC" : tz)];
    value = { title: template.title, location: template.location, body: template.body, attendees: template.attendees };
    series = { repeat: template.repeat, guests: "", mailbox: null };
    // Its calendar may be gone, or closed to them. Then it's kept to themselves until they say otherwise, rather than shown to everyone.
    const there = teams.some((t) => t.id === template.teamCalendarId);
    [isPrivate, inTeam, category] = [template.isPrivate || (template.teamCalendarId !== null && !there), there ? template.teamCalendarId : null, template.category];
  }
  // The form asks for the last day, and an all-day event ends at the midnight after it.
  if (allDay) [from, to] = [from.slice(0, 10), addDays(to.slice(0, 10), -1)];
  const [mailboxes, calendars, own] = await Promise.all([team().mail.mailboxes(session), team().calendars.list(session), team().events.settings(session)]);
  const boxes = mailboxes.filter((b) => b.transport === "imap");
  return (
    <div className="page page--narrow">
      <h1>{copied ? "Duplicate event" : "New event"}</h1>
      {templates.length > 0 && !copied && !task && (
        <nav aria-label="Templates" className="inline templates">
          <span className="note">Start from</span>
          {templates.map((t) => (
            <Link key={t.id} href={`/calendar/new?${new URLSearchParams({ template: t.id, ...(chosen ? { day: chosen } : {}) })}`} className="button" aria-current={t.id === q.template ? "page" : undefined}>
              {t.name}
            </Link>
          ))}
        </nav>
      )}
      <EventForm
        key={q.template ?? q.from ?? ""}
        id={null}
        tz={tz}
        boxes={boxes}
        calendars={calendars.filter((c) => !c.signedOut && !c.readOnly).map(({ id, name, address, title }) => ({ id, name: title ? `${title}, ${name}` : name, address }))}
        members={auth().listWorkspaceMembers(session.workspaceId)}
        teams={teams}
        team={inTeam}
        category={category}
        categories={categories}
        isPrivate={isPrivate}
        allDay={allDay}
        canSwitch
        series={series}
        callLink={team().events.linksCalls ? own.callLinks : undefined}
        value={{ ...value, starts: from, ends: to }}
      />
    </div>
  );
}
