import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { TaskMark } from "@/components/record";
import { addDays, brief, dayLabel, dayOf, fromLocal, fullDate, timeOnly } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, inbox, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { isMyDue, isMyEvent, isOver, stillWaiting } from "@/lib/today";
import { humanise } from "../docket/responses/labels";
import { InboxRow } from "../inbox/row";
import { moveTask } from "../tasks/actions";

export const metadata: Metadata = { title: "Today" };

/** Each part shows this many, then says where the rest are. */
const MOST = 10;

function Part({ id, title, count, more, children }: { id: string; title: string; count: number; more?: { href: string; label: string } | undefined; children: ReactNode }) {
  return (
    <section className="group" aria-labelledby={id}>
      <h2 id={id}>
        {title} <span className="count">{count}</span>
      </h2>
      <ul className="rows">{children}</ul>
      {more && (
        <p className="under">
          <Link href={more.href}>{more.label}</Link>
        </p>
      )}
    </section>
  );
}

export default async function TodayPage() {
  const session = await requireSession();
  const tz = await timeZone();
  const now = new Date();
  const today = dayOf(now, tz);
  const me = session.user.id;
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const [found, given, loose, items, mine, nobodys] = await Promise.all([
    orNotFound(team().events.between(session, fromLocal(`${today}T00:00`, tz), fromLocal(`${addDays(today, 1)}T00:00`, tz))),
    team().tasks.list(session, { assignee: "me", due: "week", today, sort: "due" }),
    team().tasks.list(session, { assignee: "none", due: "week", today, sort: "due" }),
    team().inbox.list(session),
    inbox().list(session, { assignee: "me" }),
    // Only people who can take one on are asked to.
    canEdit ? inbox().list(session, { assignee: "none" }) : null,
  ]);

  const events = found.filter((e) => isMyEvent(e, me, today));
  const tasks = [...given, ...loose].filter((t) => isMyDue(t, me, today)).sort((a, b) => a.dueOn!.localeCompare(b.dueOn!) || b.priority - a.priority);
  const waiting = stillWaiting(items, tasks, events);
  // One with a decision is only waiting to be closed.
  const undecided = (p: typeof mine | null) => (p ? p.counts.open! - p.counts.decided! : 0);
  const responses = [...mine.rows, ...(nobodys?.rows ?? [])].filter((r) => !r.outcome);
  const responseCount = undecided(mine) + undecided(nobodys);
  const left = events.filter((e) => !isOver(e, now)).length + tasks.length + waiting.length + responseCount;

  return (
    <div className="page">
      <header className="bar">
        <h1>Today</h1>
        <time dateTime={today}>{new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(now)}</time>
        <p className="push today__left">{left ? `${left} left` : "All clear"}</p>
      </header>

      {events.length > 0 && (
        <Part id="today-events" title="Calendar" count={events.length}>
          {events.map((e) => {
            const over = isOver(e, now);
            return (
              <li key={e.href} data-row className="row">
                <span className="today__when">{e.allDay ? "All day" : dayOf(e.startsAt, tz) < today ? `Until ${brief(e.endsAt, tz, now)}` : timeOnly(e.startsAt, tz)}</span>
                <Link href={e.href} className="row__main">
                  <span className={over ? "row__line is-quiet" : "row__line"}>{e.title}</span>
                  {e.location && <span className="row__sub">{e.location}</span>}
                </Link>
                {e.answer === "asked" && !over && <span className="kind is-urgent">not answered</span>}
                {over && <span className="kind">over</span>}
              </li>
            );
          })}
        </Part>
      )}

      {tasks.length > 0 && (
        <Part id="today-tasks" title="Due" count={tasks.length} more={tasks.length > MOST ? { href: "/tasks?assignee=me&sort=due", label: "All your tasks" } : undefined}>
          {tasks.slice(0, MOST).map((t) => (
            <li key={t.id} data-row className="row">
              <TaskMark status={t.status} />
              <span className="ref">{t.ref}</span>
              <Link href={`/tasks/${t.id}`} className="row__main">
                <span className="row__line">{t.title}</span>
              </Link>
              <span className={t.dueOn! < today ? "row__due is-late" : "row__due"}>{t.dueOn! < today ? `Overdue ${dayLabel(t.dueOn!)}` : "Today"}</span>
              {canEdit && (
                <ActionButton action={moveTask.bind(null, t.id, "done")} hotkey="e" className="quiet" aria-label={`Done: ${t.title}`}>
                  Done
                </ActionButton>
              )}
            </li>
          ))}
        </Part>
      )}

      {waiting.length > 0 && (
        <Part id="today-waiting" title="Waiting for you" count={waiting.length} more={waiting.length > MOST ? { href: "/inbox", label: "Everything in your inbox" } : undefined}>
          {waiting.slice(0, MOST).map((n) => (
            <InboxRow key={n.id} n={n} tz={tz} />
          ))}
        </Part>
      )}

      {responseCount > 0 && (
        <Part id="today-responses" title="Form responses" count={responseCount} more={responseCount > Math.min(responses.length, MOST) ? { href: "/docket/responses", label: "All open responses" } : undefined}>
          {responses.slice(0, MOST).map((r) => (
            <li key={r.id} data-row className="row">
              <Link href={`/docket/responses/${r.id}`} className="row__main">
                <span className="row__line">{r.summary || r.reference}</span>
                <span className="row__sub">{r.formTitle}</span>
              </Link>
              <span className="kind">{humanise(r.status)}</span>
              <span className="row__who">{r.assigneeId ? "You" : "Nobody"}</span>
              <time dateTime={r.submittedAt.toISOString()} title={fullDate(r.submittedAt, tz)}>
                {brief(r.submittedAt, tz, now)}
              </time>
            </li>
          ))}
        </Part>
      )}

      {!left && (
        <div className="empty">
          <p>All clear. Today&apos;s meetings, tasks that are due, mail and messages for you, and form responses nobody has taken show up here.</p>
        </div>
      )}
    </div>
  );
}
