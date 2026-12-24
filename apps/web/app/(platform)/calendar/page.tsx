import type { EventItem } from "@platform/team/server";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "@/components/link";
import { daysOf, isView, VIEWS, type GridEvent, type View } from "@/lib/calendar-grid";
import { addDays, addMonths, dayOf, fromLocal, monthWeeks } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Agenda } from "./agenda";
import { Grid } from "./grid";
import { Month } from "./month";
import { Remember, ZoneNotice } from "./notices";

export const metadata: Metadata = { title: "Calendar" };
const say = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
const isDay = (x: string | undefined): x is string => x !== undefined && /^(19|20)\d{2}-\d{2}-\d{2}$/.test(x) && new Date(`${x}T00:00:00Z`).toJSON()?.slice(0, 10) === x;
const HOTKEYS: Record<View, string> = { day: "d", three: "y", week: "w", month: "m", agenda: "a" };

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const [tz, q, jar] = await Promise.all([timeZone(), searchParams, cookies()]);
  const today = dayOf(new Date(), tz);
  const kept = jar.get("calendar_view")?.value;
  // Links from elsewhere name a month.
  const month = q.month && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(q.month) ? q.month : undefined;
  const view: View = isView(q.view) ? q.view : isView(kept) ? kept : "month";
  const day = isDay(q.day) ? q.day : month && month !== today.slice(0, 7) ? `${month}-01` : today;
  const weeks = view === "month" ? monthWeeks(day.slice(0, 7)) : [];
  const days = view === "month" ? weeks.flat() : daysOf(view, day);
  const [first, end] = [days[0]!, addDays(days.at(-1)!, 1)];
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const timed = view === "day" || view === "three" || view === "week";
  const [found, due, settings, hours, mine] = await Promise.all([
    orNotFound(team().events.between(session, fromLocal(`${first}T00:00`, tz), fromLocal(`${end}T00:00`, tz))),
    team().tasks.due(session, first, end),
    team().events.settings(session),
    team().bookings.availability(session),
    timed && canEdit ? team().tasks.list(session, { assignee: "me" }) : [],
  ]);
  const me = session.user.id;
  const events = found.map((e: EventItem): GridEvent => ({
    id: e.id,
    at: e.rule ? e.at!.toISOString() : null,
    href: e.href,
    title: e.title,
    location: e.location,
    starts: e.startsAt.toISOString(),
    ends: e.endsAt.toISOString(),
    allDay: e.allDay,
    isMine: e.attendees.includes(me),
    isPrivate: e.ownerId !== null,
    declined: e.answer === "declined",
    unanswered: e.answer === "asked",
    colour: e.colour,
    canMove: canEdit && !e.allDay && (e.calendarId === null || (e.createdBy === me && !e.remote?.locked)),
    told: !!e.outside,
  }));
  const tasks = due.map((t) => ({ id: t.id, title: t.title, dueOn: t.dueOn! }));
  const by = view === "month" ? 0 : view === "agenda" ? 30 : days.length;
  const to = (n: number) => (view === "month" ? `${addMonths(day.slice(0, 7), n)}-01` : addDays(day, n * by));
  const name =
    view === "month"
      ? say(day, { month: "long", year: "numeric" })
      : view === "day"
        ? say(day, { weekday: "long", day: "numeric", month: "long", year: "numeric" })
        : `${say(first, { day: "numeric", month: "short" })} to ${say(days.at(-1)!, { day: "numeric", month: "short", year: "numeric" })}`;
  const isNow = view === "month" ? day.slice(0, 7) === today.slice(0, 7) : days.includes(today);
  const stale = [...new Set([settings.tz, hours?.tz ?? ""])].filter((z) => z && z !== tz);
  return (
    <div className="page page--wide">
      <Remember view={view} />
      <header className="bar">
        <h1>{name}</h1>
        <nav aria-label="Dates" className="tabs">
          <Link href={`/calendar?view=${view}&day=${to(-1)}`} data-hotkey="p">
            Earlier
          </Link>
          <Link href={`/calendar?view=${view}`} data-hotkey="t" aria-current={isNow ? "page" : undefined}>
            Today
          </Link>
          <Link href={`/calendar?view=${view}&day=${to(1)}`} data-hotkey="n">
            Later
          </Link>
        </nav>
        {canEdit && (
          <Link href={`/calendar/new${isNow ? "" : `?day=${day}`}`} className="button button--primary push">
            New event
          </Link>
        )}
      </header>
      <div className="bar bar--under">
        <nav aria-label="Views" className="tabs">
          {(Object.keys(VIEWS) as View[]).map((v) => (
            <Link key={v} href={`/calendar?view=${v}&day=${view === "month" && isNow ? today : day}`} data-hotkey={HOTKEYS[v]} aria-current={v === view ? "page" : undefined}>
              {VIEWS[v]}
            </Link>
          ))}
        </nav>
        <Link href="/calendar/settings" className="push">
          Settings
        </Link>
        {canEdit && <Link href="/calendar/booking">Booking pages</Link>}
      </div>
      {canEdit && stale.length > 0 && jar.get("zone_kept")?.value !== encodeURIComponent(tz) && <ZoneNotice tz={tz} was={stale} />}
      {view === "month" ? (
        <Month month={day.slice(0, 7)} weeks={weeks} events={events} tasks={tasks} tz={tz} today={today} canEdit={canEdit} />
      ) : view === "agenda" ? (
        <Agenda days={days} events={events} tasks={tasks} tz={tz} today={today} />
      ) : (
        <Grid days={days} events={events} tasks={tasks} plan={mine.slice(0, 50).map((t) => ({ id: t.id, title: t.title, ref: t.ref, dueOn: t.dueOn }))} tz={tz} today={today} canEdit={canEdit} />
      )}
    </div>
  );
}
