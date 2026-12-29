import { meetingLink } from "@platform/team/calendar";
import { isLate, planKey } from "@platform/team/day";
import { isFinished } from "@platform/team/model";
import type { PlanItem, TaskListItem } from "@platform/team/server";
import { DAY, wallClock } from "@platform/team/time";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { TaskMark } from "@/components/record";
import { addDays, brief, dayLabel, dayOf, fromLocal, fullDate, timeOnly } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { isShown } from "@/lib/menu";
import { auth, chosenApps, inbox, team } from "@/lib/platform";
import { thisDevice } from "@/lib/push-device";
import { hourClock, timeZone } from "@/lib/time";
import { isMyEvent, isOver, stillWaiting } from "@/lib/today";
import { Grid } from "../calendar/grid";
import { shownTo } from "../calendar/shown";
import { humanise } from "../docket/responses/labels";
import { InboxRow } from "../inbox/row";
import { moveTask } from "../tasks/actions";
import { keepTime, madePlan, planFor, takeOff } from "./actions";
import { PhoneHint } from "./phone-hint";
import { Capture, MyDay, Next, Offered, type PlanRow } from "./plan";

export const metadata: Metadata = { title: "Today" };

/** The inbox and form responses show this many, then say where the rest are. What's due is always shown in full. */
const MOST = 10;
/** Tasks offered to plan. The rest are on the Tasks page. */
const OFFERED = 30;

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
  const clock = await hourClock();
  const now = new Date();
  const today = dayOf(now, tz);
  const me = session.user.id;
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const forms = isShown(chosenApps(session), "docket");
  const [found, due, items, mine, nobodys, plan, open] = await Promise.all([
    orNotFound(team().events.between(session, fromLocal(`${today}T00:00`, tz), fromLocal(`${addDays(today, 1)}T00:00`, tz))),
    team().tasks.dueFor(session, today),
    team().inbox.list(session),
    // One with a decision is only waiting to be closed.
    forms ? inbox().list(session, { assignee: "me", undecided: true }) : null,
    // Only people who can take one on are asked to.
    canEdit && forms ? inbox().list(session, { assignee: "none", undecided: true }) : null,
    team().day.get(session, today),
    team().tasks.list(session, { assignee: "me" }),
  ]);
  const [here, notices] = await Promise.all([thisDevice(), team().notices.settings(session)]);
  const planned = [...plan.day, ...plan.evening];
  const details = new Map((await team().tasks.some(session, [...planned, ...plan.left].flatMap((p) => (p.kind === "task" ? [p.id] : [])))).map((t) => [t.id, t]));

  const all = found.filter((e) => isMyEvent(e, me, today));
  // Time kept for a planned task is that task, not a meeting.
  const blocks = new Set(planned.flatMap((p) => p.block?.id ?? []));
  const meetings = all.filter((e) => !blocks.has(e.id));
  const onPlan = new Set(planned.map(planKey));
  const mainOf = (e: { id: string; seriesId: string | null }) => e.seriesId ?? e.id;
  const eventOnPlan = (e: { id: string; seriesId: string | null }) => onPlan.has(`event:${e.id}`) || onPlan.has(`event:${mainOf(e)}`);
  const events = meetings.filter((e) => !eventOnPlan(e));
  const tasks = due.filter((t) => !onPlan.has(`task:${t.id}`));
  const offered = open.filter((t) => !onPlan.has(`task:${t.id}`) && !plan.left.some((p) => p.id === t.id) && !tasks.some((d) => d.id === t.id));
  const waiting = stillWaiting(items, [...due, ...planned.filter((p) => p.kind === "task")], all);
  const responses = [...(mine?.rows ?? []), ...(nobodys?.rows ?? [])];
  const responseCount = (mine?.total ?? 0) + (nobodys?.total ?? 0);
  const row = (p: PlanItem): PlanRow => {
    const t: TaskListItem | undefined = p.kind === "task" ? details.get(p.id) : undefined;
    const e = p.kind === "event" ? found.find((x) => x.id === p.id || mainOf(x) === p.id) : undefined;
    const time = e && !e.allDay ? e : p.block && dayOf(p.block.startsAt, tz) === today ? p.block : undefined;
    return {
      key: planKey(p),
      id: p.id,
      kind: p.kind,
      title: p.about.title,
      href: e?.href ?? p.about.href,
      status: t?.status,
      due: t?.dueOn && t.dueOn <= today ? { text: t.dueOn < today ? `Overdue ${dayLabel(t.dueOn)}` : "Due today", late: t.dueOn < today } : undefined,
      when: time ? `${timeOnly(time.startsAt, tz, clock)} to ${timeOnly(time.endsAt, tz, clock)}` : e ? "All day" : undefined,
      blockId: p.block?.id,
      done: t ? isFinished(t.status) : p.kind === "event" && (!e || isOver(e, now)),
    };
  };
  const rows = planned.map(row);
  const upcoming = meetings.filter((e) => e.answer !== "asked" || !isOver(e, now)).map(({ id, title, href, startsAt, endsAt, allDay, location, body }) => ({ id, title, href, startsAt, endsAt, allDay, meeting: meetingLink({ location, body }) }));
  const late = isLate(now, tz);
  const left = events.filter((e) => !isOver(e, now)).length + rows.filter((r) => !r.done).length + tasks.length + waiting.length + responseCount;

  return (
    <div className="page page--wide today">
      <header className="bar">
        <h1>Today</h1>
        <time dateTime={today}>{new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(now)}</time>
        <p className="push today__left">{left ? `${left} left` : "All clear"}</p>
        <Link href="/today/review" className={late && !plan.reviewed ? "button" : undefined}>
          {plan.reviewed ? "Your look back" : "Look back on the day"}
        </Link>
      </header>
      {team().notices.offered.push && <PhoneHint on={!!here && notices.devices.some((d) => d.id === here)} />}
      <Next meetings={upcoming} tz={tz} now={now} calls={team().calls.offered} />
      <div className="today__cols">
        <div className="today__main">
          {canEdit && <Capture />}

          {!plan.planned && !late && (plan.left.length > 0 || plan.before) && (
            <section className="today__plan" aria-labelledby="plan-h">
              <h2 id="plan-h">Plan your day</h2>
              {plan.before && (
                <div className="today__note">
                  <p className="note">You wrote on {dayLabel(plan.before.day)}:</p>
                  <p className="today__said">{plan.before.note}</p>
                </div>
              )}
              <p className="note">{plan.left.length ? "Choose what to carry over, add anything else, and put it in order." : "Add what you mean to do today, and put it in order."}</p>
              <ActionButton action={madePlan.bind(null, today)}>My plan is made</ActionButton>
            </section>
          )}
          {plan.left.length > 0 && (
            <section className="group" aria-labelledby="today-over">
              <h2 id="today-over">
                Left from before <span className="count">{plan.left.length}</span>
              </h2>
              <ul className="rows">
                {plan.left.map((p) => (
                  <li key={p.id} data-row className="row">
                    <TaskMark status={details.get(p.id)?.status ?? "todo"} />
                    <Link href={p.about.href} className="row__main">
                      <span className="row__line">{p.about.title}</span>
                    </Link>
                    <span className="row__due">planned {dayLabel(p.on)}</span>
                    <ActionButton action={planFor.bind(null, [planKey(p)], today)} className="quiet" aria-label={`Do today: ${p.about.title}`}>
                      Do today
                    </ActionButton>
                    <ActionButton action={takeOff.bind(null, [planKey(p)])} className="quiet" aria-label={`Let go: ${p.about.title}`} title="Takes it off your plan. The task stays.">
                      Let go
                    </ActionButton>
                  </li>
                ))}
              </ul>
              {plan.left.length > 1 && (
                <p className="under">
                  <ActionButton action={planFor.bind(null, plan.left.map(planKey), today)} className="quiet">
                    Do them all today
                  </ActionButton>
                </p>
              )}
            </section>
          )}

          <MyDay day={today} rows={rows} order={{ day: plan.day.map(planKey), evening: plan.evening.map(planKey) }} canEdit={canEdit} />

          {offered.length > 0 && (
            <details className="edit plan" open={!plan.planned && !late && !planned.length}>
              <summary>Your other tasks</summary>
              <p className="note">{canEdit ? "Add one to your day, or drag it to a time to keep an hour for it. Its due date stays as it is." : "Add one to your day. Its due date stays as it is."}</p>
              <ul className="rows">
                {offered.slice(0, OFFERED).map((t) => (
                  <Offered key={t.id} id={t.id} draggable={canEdit}>
                    <TaskMark status={t.status} />
                    <Link href={`/tasks/${t.id}`} className="row__main" draggable={false}>
                      <span className="row__line">{t.title}</span>
                    </Link>
                    {t.dueOn && <span className="row__due">due {dayLabel(t.dueOn)}</span>}
                    <ActionButton action={planFor.bind(null, [`task:${t.id}`], today)} className="quiet" aria-label={`Add to My Day: ${t.title}`}>
                      Add to My Day
                    </ActionButton>
                  </Offered>
                ))}
              </ul>
              {offered.length > OFFERED && (
                <p className="under">
                  <Link href="/tasks">All your tasks</Link>
                </p>
              )}
            </details>
          )}

          {events.length > 0 && (
            <Part id="today-events" title="Calendar" count={events.length}>
              {events.map((e) => {
                const over = isOver(e, now);
                return (
                  <li key={e.href} data-row className="row">
                    <span className="today__when">{e.allDay ? "All day" : dayOf(e.startsAt, tz) < today ? `Until ${brief(e.endsAt, tz, clock, now)}` : timeOnly(e.startsAt, tz, clock)}</span>
                    <Link href={e.href} className="row__main">
                      <span className={over ? "row__line is-quiet" : "row__line"}>{e.title}</span>
                      {e.location && <span className="row__sub">{e.location}</span>}
                    </Link>
                    {e.answer === "asked" && !over && <span className="kind is-urgent">not answered</span>}
                    {over && <span className="kind">over</span>}
                    {!over && (
                      <ActionButton action={planFor.bind(null, [`event:${mainOf(e)}`], today)} className="quiet" aria-label={`Add to My Day: ${e.title}`}>
                        Add to My Day
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </Part>
          )}

          {tasks.length > 0 && (
            <Part id="today-tasks" title="Due" count={tasks.length}>
              {tasks.map((t) => (
                <Offered key={t.id} id={t.id} draggable={canEdit}>
                  <TaskMark status={t.status} />
                  <span className="ref">{t.ref}</span>
                  <Link href={`/tasks/${t.id}`} className="row__main" draggable={false}>
                    <span className="row__line">{t.title}</span>
                  </Link>
                  <span className={t.dueOn! < today ? "row__due is-late" : "row__due"}>{t.dueOn! < today ? `Overdue ${dayLabel(t.dueOn!)}` : "Today"}</span>
                  <ActionButton action={planFor.bind(null, [`task:${t.id}`], today)} className="quiet" aria-label={`Add to My Day: ${t.title}`}>
                    Add to My Day
                  </ActionButton>
                  {canEdit && (
                    <ActionButton action={moveTask.bind(null, t.id, "done")} hotkey="e" className="quiet" aria-label={`Done: ${t.title}`}>
                      Done
                    </ActionButton>
                  )}
                </Offered>
              ))}
            </Part>
          )}

          {waiting.length > 0 && (
            <Part id="today-waiting" title="Waiting for you" count={waiting.length} more={waiting.length > MOST ? { href: "/inbox", label: "Everything in your inbox" } : undefined}>
              {waiting.slice(0, MOST).map((n) => (
                <InboxRow key={n.id} n={n} tz={tz} canEdit={canEdit} />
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
                  <time dateTime={r.submittedAt.toISOString()} title={fullDate(r.submittedAt, tz, clock)}>
                    {brief(r.submittedAt, tz, clock, now)}
                  </time>
                </li>
              ))}
            </Part>
          )}

          {!left && !rows.length && (
            <div className="empty">
              <p>All clear. Today&apos;s meetings, tasks that are due, {forms ? "mail and messages for you, and form responses nobody has taken" : "and anything waiting for you"} show up here.</p>
            </div>
          )}
        </div>
        <section className="today__time" aria-labelledby="today-time">
          <h2 id="today-time">The day by the hour</h2>
          {canEdit && <p className="note">Drag a task here to keep time for it. Only you see it.</p>}
          <Grid days={[today]} events={all.map(shownTo(me, canEdit))} tasks={[]} plan={[]} tz={tz} today={today} canEdit={canEdit} keep={keepTime} from={Math.max(0, (((wallClock(now.getTime(), tz) % DAY) + DAY) % DAY) / 60_000 - 90)} />
        </section>
      </div>
    </div>
  );
}
