import type { Metadata } from "next";
import Link from "@/components/link";
import { addDays, addMonths, dayOf, fromLocal, monthWeeks, timeOnly } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

export const metadata: Metadata = { title: "Calendar" };
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const long = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export default async function CalendarPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const tz = await timeZone();
  const today = dayOf(new Date(), tz);
  const wanted = (await searchParams).month;
  const month = wanted && /^(19|20)\d{2}-(0[1-9]|1[0-2])$/.test(wanted) ? wanted : today.slice(0, 7);
  const weeks = monthWeeks(month);
  const [first, end] = [weeks[0]![0]!, addDays(weeks.at(-1)![6]!, 1)];
  const [events, due] = await Promise.all([orNotFound(team().events.between(session, fromLocal(`${first}T00:00`, tz), fromLocal(`${end}T00:00`, tz))), team().tasks.due(session, first, end)]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const startDay = (e: { startsAt: Date; allDay: boolean }) => dayOf(e.startsAt, e.allDay ? "UTC" : tz);
  const on = (day: string) => {
    // An event that ends at midnight isn't on the next day.
    const its = events.filter((e) => startDay(e) <= day && dayOf(new Date(e.endsAt.getTime() - 1), e.allDay ? "UTC" : tz) >= day);
    return { events: its, tasks: due.filter((t) => t.dueOn === day) };
  };

  return (
    <div className="page page--wide">
      <header className="bar">
        <h1>{long(`${month}-01`, { month: "long", year: "numeric" })}</h1>
        <nav aria-label="Months" className="tabs">
          <Link href={`/calendar?month=${addMonths(month, -1)}`}>Earlier</Link>
          <Link href="/calendar" aria-current={month === today.slice(0, 7) ? "page" : undefined}>
            This month
          </Link>
          <Link href={`/calendar?month=${addMonths(month, 1)}`}>Later</Link>
        </nav>
        {canEdit && (
          <>
            <Link href="/calendar/booking" className="push">
              Booking pages
            </Link>
            <Link href="/calendar/settings">
              Connected calendars
            </Link>
            <Link href="/calendar/new" className="button button--primary">
              New event
            </Link>
          </>
        )}
      </header>
      <table className="cal">
        <caption className="sr-only">Events and due tasks</caption>
        <thead>
          <tr>
            {DAYS.map((d) => (
              <th key={d} scope="col">
                {d}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {weeks.map((week) => (
            <tr key={week[0]}>
              {week.map((day) => {
                const d = on(day);
                const empty = !d.events.length && !d.tasks.length;
                return (
                  <td key={day} className={[day.slice(0, 7) !== month && "is-out", day === today && "is-today", empty && "is-empty"].filter(Boolean).join(" ")}>
                    <p className="cal__day">
                      <span className="cal__long">{long(day, { weekday: "short", day: "numeric", month: "short" })}</span>
                      <span className="cal__n" aria-hidden="true">
                        {Number(day.slice(8))}
                      </span>
                      {day === today && <span className="sr-only">Today</span>}
                      {canEdit && (
                        <Link href={`/calendar/new?day=${day}`} className="cal__add" aria-label={`New event on ${long(day, { day: "numeric", month: "long" })}`}>
                          +
                        </Link>
                      )}
                    </p>
                    <ul>
                      {d.events.map((e) => (
                        <li key={e.href}>
                          <Link href={e.href} className={e.attendees.includes(session.user.id) ? "cal__event is-mine" : "cal__event"}>
                            {!e.allDay && startDay(e) === day && <time dateTime={e.startsAt.toISOString()}>{timeOnly(e.startsAt, tz)}</time>} {e.title}
                            {e.ownerId && <span className="sr-only"> (only you can see this)</span>}
                          </Link>
                        </li>
                      ))}
                      {d.tasks.map((t) => (
                        <li key={t.id}>
                          <Link href={`/tasks/${t.id}`} className={day < today ? "cal__task is-late" : "cal__task"}>
                            <span className="mark mark--todo" aria-hidden="true" /> <span className="sr-only">{day < today ? "Overdue task: " : "Task due: "}</span>
                            {t.title}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
