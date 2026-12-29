import { useClock } from "@/components/clock";
import Link from "@/components/link";
import type { GridEvent } from "@/lib/calendar-grid";
import { timeOnly } from "@/lib/dates";

export interface DueTask {
  id: string;
  title: string;
  dueOn: string;
}

export const eventClass = (e: GridEvent, more = "") => ["cal__event", e.isMine && "is-mine", e.colour && `is-${e.colour}`, e.declined && "is-declined", e.unanswered && "is-unanswered", more].filter(Boolean).join(" ");
/** What colours and lines say, in words. */
export const Said = ({ e }: { e: GridEvent }) => (
  <span className="sr-only">
    {e.isPrivate && " (only you can see this)"}
    {e.calendar && ` (in ${e.calendar})`}
    {e.category && ` (${e.category})`}
    {e.declined && " (you said no)"}
    {e.unanswered && " (you haven't answered)"}
  </span>
);

/** An event on one line. `time` is left out for all-day events and later days of long ones. */
export function EventLine({ e, tz, time }: { e: GridEvent; tz: string; time: boolean }) {
  const clock = useClock();
  return (
    <Link href={e.href} className={eventClass(e)}>
      {time && <time dateTime={e.starts}>{timeOnly(new Date(e.starts), tz, clock)}</time>} {e.title}
      <Said e={e} />
    </Link>
  );
}

export function TaskLine({ t, today, draggable }: { t: DueTask; today: string; draggable?: boolean }) {
  const late = t.dueOn < today;
  return (
    <Link href={`/tasks/${t.id}`} className={late ? "cal__task is-late" : "cal__task"} draggable={draggable} onDragStart={draggable ? (e) => e.dataTransfer.setData("text/x-task", t.id) : undefined}>
      <span className="mark mark--todo" aria-hidden="true" /> <span className="sr-only">{late ? "Overdue task: " : "Task due: "}</span>
      {t.title}
    </Link>
  );
}
