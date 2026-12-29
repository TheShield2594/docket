import { planKey } from "@platform/team/day";
import { isFinished } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { TaskMark } from "@/components/record";
import { addDays, dayOf, fromLocal, timeOnly } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { isMyEvent } from "@/lib/today";
import { moveTask } from "../../tasks/actions";
import { endDay, planFor, takeOff } from "../actions";

export const metadata: Metadata = { title: "Look back on the day" };

/** The end of the day: what got done, what to do with the rest, what tomorrow holds, and a note to read then. */
export default async function ReviewPage() {
  const session = await requireSession();
  const tz = await timeZone();
  const clock = await hourClock();
  const today = dayOf(new Date(), tz);
  const tomorrow = addDays(today, 1);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const [plan, next, found, due] = await Promise.all([
    team().day.get(session, today),
    team().day.get(session, tomorrow),
    orNotFound(team().events.between(session, fromLocal(`${tomorrow}T00:00`, tz), fromLocal(`${addDays(tomorrow, 1)}T00:00`, tz))),
    team().tasks.dueFor(session, tomorrow),
  ]);
  const planned = [...plan.left, ...plan.day, ...plan.evening].filter((p) => p.kind === "task");
  const details = new Map((await team().tasks.some(session, planned.map((p) => p.id))).map((t) => [t.id, t]));
  const finished = planned.filter((p) => details.has(p.id) && isFinished(details.get(p.id)!.status));
  const rest = planned.filter((p) => !finished.includes(p));
  const nextUp = [...next.day, ...next.evening];
  const kept = new Set(nextUp.flatMap((p) => p.block?.id ?? []));
  const events = found.filter((e) => isMyEvent(e, session.user.id, tomorrow) && !kept.has(e.id) && !nextUp.some((p) => p.kind === "event" && (p.id === e.id || p.id === e.seriesId)));
  const tasks = due.filter((t) => t.dueOn === tomorrow && !nextUp.some((p) => p.id === t.id));
  return (
    <div className="page">
      <p className="crumb">
        <Link href="/today" data-hotkey="u">
          Today
        </Link>
      </p>
      <h1>Look back on the day</h1>
      <section className="group" aria-labelledby="done-h">
        <h2 id="done-h">
          Finished <span className="count">{finished.length}</span>
        </h2>
        <ul className="rows">
          {finished.map((p) => (
            <li key={p.id} className="row">
              <TaskMark status={details.get(p.id)!.status} />
              <Link href={p.about.href} className="row__main">
                <span className="row__line">{p.about.title}</span>
              </Link>
            </li>
          ))}
          {!finished.length && <li className="my-day__none">Nothing on today&apos;s plan was finished.</li>}
        </ul>
      </section>
      {rest.length > 0 && (
        <section className="group" aria-labelledby="rest-h">
          <h2 id="rest-h">
            Not finished <span className="count">{rest.length}</span>
          </h2>
          <ul className="rows">
            {rest.map((p) => (
              <li key={p.id} data-row className="row">
                <TaskMark status={details.get(p.id)?.status ?? "todo"} />
                <Link href={p.about.href} className="row__main">
                  <span className="row__line">{p.about.title}</span>
                </Link>
                <ActionButton action={planFor.bind(null, [planKey(p)], tomorrow)} className="quiet" aria-label={`Tomorrow: ${p.about.title}`}>
                  Tomorrow
                </ActionButton>
                <ActionButton action={takeOff.bind(null, [planKey(p)])} className="quiet" aria-label={`Let go: ${p.about.title}`} title="Takes it off your plan. The task stays.">
                  Let go
                </ActionButton>
                {canEdit && (
                  <ActionButton action={moveTask.bind(null, p.id, "done")} hotkey="e" className="quiet" aria-label={`Done: ${p.about.title}`}>
                    Done
                  </ActionButton>
                )}
              </li>
            ))}
          </ul>
          <p className="under">
            {rest.length > 1 && (
              <ActionButton action={planFor.bind(null, rest.map(planKey), tomorrow)} className="quiet">
                Move them all to tomorrow
              </ActionButton>
            )}{" "}
            Whatever you leave here is offered again tomorrow.
          </p>
        </section>
      )}
      <section className="group" aria-labelledby="next-h">
        <h2 id="next-h">
          Tomorrow <span className="count">{nextUp.length + events.length + tasks.length}</span>
        </h2>
        <ul className="rows">
          {events.map((e) => (
            <li key={e.href} className="row">
              <span className="today__when">{e.allDay ? "All day" : timeOnly(e.startsAt, tz, clock)}</span>
              <Link href={e.href} className="row__main">
                <span className="row__line">{e.title}</span>
              </Link>
            </li>
          ))}
          {nextUp.map((p) => (
            <li key={planKey(p)} className="row">
              <span className="today__when">{p.block ? timeOnly(p.block.startsAt, tz, clock) : p.evening ? "Evening" : "Planned"}</span>
              <Link href={p.about.href} className="row__main">
                <span className="row__line">{p.about.title}</span>
              </Link>
            </li>
          ))}
          {tasks.map((t) => (
            <li key={t.id} className="row">
              <span className="today__when">Due</span>
              <Link href={`/tasks/${t.id}`} className="row__main">
                <span className="row__line">{t.title}</span>
              </Link>
            </li>
          ))}
          {!nextUp.length && !events.length && !tasks.length && <li className="my-day__none">Nothing yet.</li>}
        </ul>
      </section>
      <ActionForm action={endDay.bind(null, today)} className="fields" key={plan.note}>
        <label>
          A note about today
          <textarea name="note" rows={4} defaultValue={plan.note} maxLength={20_000} />
        </label>
        <p className="note">You can leave it empty. Only you see it, and it&apos;s shown when you next plan your day.</p>
        <button className="button--primary">{plan.reviewed ? "Save" : "End the day"}</button>
        {plan.reviewed && <p className="note">You ended the day. You can still change this.</p>}
      </ActionForm>
    </div>
  );
}
