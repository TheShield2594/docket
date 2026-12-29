import { hourClock } from "@/lib/time";
import Link from "@/components/link";
import { isOn, type GridEvent } from "@/lib/calendar-grid";
import { dayOf, timeOnly } from "@/lib/dates";
import { eventClass, Said, TaskLine, type DueTask } from "./item";

const long = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));

/** What's coming, day by day. Days with nothing on are left out. */
export async function Agenda({ days, events, tasks, tz, today }: { days: string[]; events: GridEvent[]; tasks: DueTask[]; tz: string; today: string }) {
  const clock = await hourClock();
  const list = days.map((day) => ({ day, events: events.filter((e) => isOn(e, day, tz)).sort((a, b) => Number(b.allDay) - Number(a.allDay)), tasks: tasks.filter((t) => t.dueOn === day) })).filter((d) => d.events.length || d.tasks.length);
  if (!list.length) return <p className="empty">Nothing in these 30 days.</p>;
  return (
    <div className="agenda">
      {list.map((d) => (
        <section key={d.day} aria-labelledby={`a-${d.day}`}>
          <h2 id={`a-${d.day}`}>
            {long(d.day)}
            {d.day === today && <span className="tag"> today</span>}
          </h2>
          <ul>
            {d.events.map((e) => {
              const [starts, ends] = [dayOf(new Date(e.starts), tz) === d.day, dayOf(new Date(Date.parse(e.ends) - 1), tz) === d.day];
              return (
                <li key={e.href} data-row>
                  <Link href={e.href} className={eventClass(e)}>
                    <span className="agenda__when">{e.allDay || (!starts && !ends) ? "All day" : `${starts ? timeOnly(new Date(e.starts), tz, clock) : "…"} to ${ends ? timeOnly(new Date(e.ends), tz, clock) : "…"}`}</span>
                    <span>
                      {e.title}
                      {e.location && <span className="agenda__where"> {e.location}</span>}
                      {e.category && <span className="tag"> {e.category}</span>}
                      <Said e={e} />
                    </span>
                  </Link>
                </li>
              );
            })}
            {d.tasks.map((t) => (
              <li key={t.id} data-row>
                <TaskLine t={t} today={today} />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
