import type { Metadata } from "next";
import { cookies } from "next/headers";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { daysOf, isView, VIEWS, type View } from "@/lib/calendar-grid";
import { addDays, addMonths, dayOf, fromLocal, monthWeeks } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Agenda } from "./agenda";
import { Grid } from "./grid";
import { Month } from "./month";
import { Remember, ZoneNotice } from "./notices";
import { showTeamCalendar } from "./actions";
import { QuickEvent } from "./quick";
import { shownTo } from "./shown";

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
  const [teams, categories, mailboxes, found, due, settings, hours, mine] = await Promise.all([
    orNotFound(team().teamCalendars.list(session)),
    team().events.categories(session),
    canEdit ? team().mail.mailboxes(session) : [],
    orNotFound(team().events.between(session, fromLocal(`${first}T00:00`, tz), fromLocal(`${end}T00:00`, tz))),
    team().tasks.due(session, first, end),
    team().events.settings(session),
    team().bookings.availability(session),
    timed && canEdit ? team().tasks.list(session, { assignee: "me" }) : [],
  ]);
  // Links to other dates and views keep it.
  const category = q.category?.slice(0, 40) || undefined;
  const keep = category ? `&category=${encodeURIComponent(category)}` : "";
  const here = `/calendar?view=${view}&day=${day}`;
  const events = found.filter((e) => !category || e.category === category).map(shownTo(session.user.id, canEdit));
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
          <Link href={`/calendar?view=${view}&day=${to(-1)}${keep}`} data-hotkey="p">
            Earlier
          </Link>
          <Link href={`/calendar?view=${view}${keep}`} data-hotkey="t" aria-current={isNow ? "page" : undefined}>
            Today
          </Link>
          <Link href={`/calendar?view=${view}&day=${to(1)}${keep}`} data-hotkey="n">
            Later
          </Link>
        </nav>
        {canEdit && (
          <Link href={`/calendar/new${isNow ? "" : `?day=${day}`}`} className="button button--primary push">
            New event
          </Link>
        )}
      </header>
      {canEdit && <QuickEvent people={auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }))} me={session.user.id} boxes={mailboxes.filter((b) => b.transport === "imap").map((b) => ({ id: b.id, address: b.address }))} tz={tz} />}
      <div className="bar bar--under">
        <nav aria-label="Views" className="tabs">
          {(Object.keys(VIEWS) as View[]).map((v) => (
            <Link key={v} href={`/calendar?view=${v}&day=${view === "month" && isNow ? today : day}${keep}`} data-hotkey={HOTKEYS[v]} aria-current={v === view ? "page" : undefined}>
              {VIEWS[v]}
            </Link>
          ))}
        </nav>
        {(teams.length > 0 || categories.length > 0 || category) && (
          <details className="pop push">
            <summary>{category ? `Showing ${category}` : "Show"}</summary>
            <div className="pop__body cal-show">
              {teams.length > 0 && (
                <>
                  <h2>Team calendars</h2>
                  <ul>
                    {teams.map((c) => (
                      <li key={c.id}>
                        <ActionButton action={showTeamCalendar.bind(null, c.id, !c.shown)} className="quiet" aria-pressed={c.shown}>
                          <span className={c.shown ? `dot dot--tint is-${c.colour}` : `dot dot--tint is-off is-${c.colour}`} aria-hidden="true" /> {c.name}
                          {!c.shown && <span className="kind">hidden</span>}
                        </ActionButton>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {(categories.length > 0 || category) && (
                <>
                  <h2>Category</h2>
                  <ul>
                    <li>
                      <Link href={here} aria-current={category ? undefined : "page"}>
                        All
                      </Link>
                    </li>
                    {categories.map((c) => (
                      <li key={c}>
                        <Link href={`${here}&category=${encodeURIComponent(c)}`} aria-current={c === category ? "page" : undefined}>
                          {c}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          </details>
        )}
        <Link href="/calendar/settings" className={teams.length || categories.length || category ? undefined : "push"}>
          Settings
        </Link>
        {canEdit && <Link href="/calendar/booking">Booking pages</Link>}
      </div>
      {canEdit && stale.length > 0 && jar.get("zone_kept")?.value !== encodeURIComponent(tz) && <ZoneNotice tz={tz} was={stale} />}
      {view === "month" ? (
        <Month carry={keep} month={day.slice(0, 7)} weeks={weeks} events={events} tasks={tasks} tz={tz} today={today} canEdit={canEdit} />
      ) : view === "agenda" ? (
        <Agenda days={days} events={events} tasks={tasks} tz={tz} today={today} />
      ) : (
        <Grid carry={keep} days={days} events={events} tasks={tasks} plan={mine.slice(0, 50).map((t) => ({ id: t.id, title: t.title, ref: t.ref, dueOn: t.dueOn }))} tz={tz} today={today} canEdit={canEdit} />
      )}
    </div>
  );
}
