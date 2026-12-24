import Link from "@/components/link";
import { isOn, type GridEvent } from "@/lib/calendar-grid";
import { dayOf } from "@/lib/dates";
import { EventLine, TaskLine, type DueTask } from "./item";

const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const long = (day: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

export function Month({ month, weeks, events, tasks, tz, today, canEdit }: { month: string; weeks: string[][]; events: GridEvent[]; tasks: DueTask[]; tz: string; today: string; canEdit: boolean }) {
  return (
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
              const its = events.filter((e) => isOn(e, day, tz));
              const due = tasks.filter((t) => t.dueOn === day);
              const empty = !its.length && !due.length;
              return (
                <td key={day} className={[day.slice(0, 7) !== month && "is-out", day === today && "is-today", empty && "is-empty"].filter(Boolean).join(" ")}>
                  <p className="cal__day">
                    <Link href={`/calendar?view=day&day=${day}`} className="cal__to">
                      <span className="cal__long">{long(day, { weekday: "short", day: "numeric", month: "short" })}</span>
                      <span className="cal__n" aria-hidden="true">
                        {Number(day.slice(8))}
                      </span>
                    </Link>
                    {day === today && <span className="sr-only">Today</span>}
                    {canEdit && (
                      <Link href={`/calendar/new?day=${day}`} className="cal__add" aria-label={`New event on ${long(day, { day: "numeric", month: "long" })}`}>
                        +
                      </Link>
                    )}
                  </p>
                  <ul>
                    {its.map((e) => (
                      <li key={e.href}>
                        <EventLine e={e} tz={tz} time={!e.allDay && dayOf(new Date(e.starts), tz) === day} />
                      </li>
                    ))}
                    {due.map((t) => (
                      <li key={t.id}>
                        <TaskLine t={t} today={today} />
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
  );
}
