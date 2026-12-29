import { isFinished, PRIORITIES, TASK_STATUS_LABEL, TASK_STATUSES } from "@platform/team/model";
import { SNOOZES } from "@platform/team/snooze";
import { DEFAULT_DUE_TIME, formatRepeatRule, REMIND_BEFORE, REMINDERS_MOST, remindLabel, REPEAT_FREQUENCIES } from "@platform/team/tasks";
import type { SeenBy } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { Approved } from "@/components/approved";
import { Assist } from "@/components/assist";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Mute } from "@/components/mute";
import { Discussion, Linked, PeopleOptions, TaskMark } from "@/components/record";
import { PullMark } from "@/components/pull-link";
import { Rich } from "@/components/rich";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { addDays, dayOf, fullDate, localInput, sayTime } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { isShown } from "@/lib/menu";
import { auth, chosenApps, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { addLabel, addReminder, addSubtask, commentOnTask, deleteTask, dontRemind, moveTask, remindLater, removeReminder, setTaskPrivate, takeLabel, updateTask } from "../actions";
import { Focus } from "./focus";
import { PlanButton } from "../../today/plan";
import { attachPull, detachPull } from "../github/actions";

type Props = { params: Promise<{ taskId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { task } = await orNotFound(team().tasks.get(await requireSession(), (await params).taskId));
  return { title: `${task.ref} ${task.title}` };
}

export default async function TaskPage({ params }: Props) {
  const session = await requireSession();
  const { taskId: id } = await params;
  const [{ task, history, linked, subtasks, parent, reminders, later, focus }, sections, labels, focusing, projects, tz, pulls] = await Promise.all([orNotFound(team().tasks.get(session, id)), team().tasks.sections(session), team().tasks.labels(session), team().tasks.focusing(session), team().tasks.projects(session), timeZone(), orNotFound(team().github.ofTask(session, id))]);
  const clock = await hourClock();
  const onPlan = await team().day.has(session, { kind: "task", id }, dayOf(new Date(), tz));
  const members = auth().listWorkspaceMembers(session.workspaceId);
  // Nobody else can have a private one.
  const assignable = members.filter((m) => !task.isPrivate || m.user.id === session.user.id);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const update = updateTask.bind(null, id);
  const approvals = await team().assistant.approvals(session, "task", [id]);
  const ofProject = sections.filter((x) => x.projectId === task.projectId);
  const now = new Date();
  const mine = task.createdBy === session.user.id;
  const seen: SeenBy = task.isPrivate ? { everyone: false, owner: session.user.name, mine: true, with: [], more: false } : { everyone: true };
  const shut = subtasks.filter((t) => t.isPrivate).length;
  // A version key, so the fields follow changes other people make.
  const version = task.updatedAt.getTime();

  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "task", id }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/tasks" data-hotkey="u">
          Tasks
        </Link>{" "}
        /{" "}
        {parent && (
          <>
            <Link href={`/tasks/${parent.id}`}>
              {parent.ref} {parent.title}
            </Link>{" "}
            /{" "}
          </>
        )}
        {task.ref} <SeenByBadge seen={seen} />
      </p>
      <header className="bar">
      <h1 className="titled">
        <TaskMark status={task.status} /> {task.title} {task.repeatRule && <span className="kind" title={formatRepeatRule(task.repeatRule)}>↻ {formatRepeatRule(task.repeatRule)}</span>}
      </h1>
        <Assist session={session} about={{ kind: "task", id }} push />
      </header>
      <div className="record">
        <div className="record__main">
          <Approved list={approvals.get(id)} tz={tz} />
          {task.body ? <Rich text={task.body} /> : <p className="note">No description.</p>}
          <section className="block" aria-labelledby="subtasks-h">
            <h2 id="subtasks-h">
              Subtasks {task.subtaskTotal > 0 && <span className="count">{task.subtaskDone}/{task.subtaskTotal}</span>}
            </h2>
            {subtasks.length > 0 && (
              <ul className="rows">
                {subtasks.map((s) => (
                  <li key={s.id} className="row">
                    <TaskMark status={s.status} />
                    <span className="ref">{s.ref}</span>
                    <Link href={`/tasks/${s.id}`} className="row__main">
                      <span className={isFinished(s.status) ? "row__line is-done" : "row__line"}>{s.title}</span>
                    </Link>
                    {s.isPrivate && !task.isPrivate && <span className="kind">only you</span>}
                    {s.dueOn && <span className="row__due">{s.dueOn}</span>}
                    {canEdit && (
                      <ActionButton action={moveTask.bind(null, s.id, isFinished(s.status) ? "todo" : "done")} className="quiet" aria-label={`${isFinished(s.status) ? "Reopen" : "Done"}: ${s.title}`}>
                        {isFinished(s.status) ? "Reopen" : "Done"}
                      </ActionButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && (
              <ActionForm action={addSubtask.bind(null, id)} reset className="quick" aria-label="Add a subtask">
                <input name="title" required maxLength={200} placeholder="Add a subtask…" aria-label="Subtask title" autoComplete="off" />
                <button>Add</button>
              </ActionForm>
            )}
          </section>
          {canEdit && (
            <details className="edit">
              <summary>Edit title and description</summary>
              <ActionForm action={update} className="fields" key={version}>
                <label>
                  Title
                  <input name="title" defaultValue={task.title} required maxLength={200} />
                </label>
                <MentionInput name="body" label="Description" showLabel defaultValue={task.body} rows={8} attach={{ task: id }} />
                <button>Save</button>
              </ActionForm>
            </details>
          )}
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={canEdit} members={members} comment={commentOnTask.bind(null, id)} attach={canEdit ? { task: id } : undefined} />
        </div>
        <aside className="record__side" aria-label="Details">
          <ActionForm action={update} auto className="fields block" key={version}>
            <fieldset disabled={!canEdit}>
              <legend className="sr-only">Details</legend>
              <label>
                Status
                <select name="status" defaultValue={task.status}>
                  {TASK_STATUSES.map((s) => (
                    <option key={s} value={s}>
                      {TASK_STATUS_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Assigned to
                <select name="assignee" defaultValue={task.assigneeId ?? ""}>
                  <PeopleOptions members={assignable} />
                </select>
              </label>
              <label>
                Priority
                <select name="priority" defaultValue={task.priority}>
                  {PRIORITIES.map((p, i) => (
                    <option key={p} value={i}>
                      {p}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Project
                <select name="project" defaultValue={task.projectId ?? ""}>
                  <option value="">None</option>
                  {task.projectId && !projects.some((p) => p.id === task.projectId) && <option value={task.projectId}>{task.projectName} (archived)</option>}
                  {projects.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              {ofProject.length > 0 && (
                <label>
                  Section
                  <select name="section" defaultValue={task.sectionId ?? ""}>
                    <option value="">None</option>
                    {ofProject.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Due
                <input name="due" type="date" defaultValue={task.dueOn ?? ""} />
              </label>
              {task.dueOn && (
                <label>
                  Time{task.dueTime && task.dueTz && task.dueTz !== tz && <span className="note"> in {task.dueTz}</span>}
                  <input name="time" type="time" defaultValue={task.dueTime ?? ""} />
                </label>
              )}
              <label>
                Repeat
                <select name="repeat" defaultValue={task.repeatRule ?? ""}>
                  <option value="">Never</option>
                  {REPEAT_FREQUENCIES.map((rule) => (
                    <option key={rule} value={rule}>
                      {formatRepeatRule(rule)}
                    </option>
                  ))}
                  {task.repeatRule && !(REPEAT_FREQUENCIES as readonly string[]).includes(task.repeatRule) && <option value={task.repeatRule}>{formatRepeatRule(task.repeatRule)}</option>}
                </select>
              </label>
            </fieldset>
          </ActionForm>
          {(canEdit || task.labels.length > 0) && (
            <section className="block" aria-labelledby="labels-h">
              <h2 id="labels-h">Labels</h2>
              {task.labels.length > 0 && (
                <ul className="tags">
                  {task.labels.map((l) => (
                    <li key={l.id}>
                      <Link href={`/tasks?view=list&label=${l.id}`}>{l.name}</Link>
                      {canEdit && (
                        <ActionButton action={takeLabel.bind(null, id, l.id)} className="quiet" aria-label={`Take off ${l.name}`}>
                          ×
                        </ActionButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && (
                <ActionForm action={addLabel.bind(null, id)} reset className="aside__add">
                  <input name="name" required maxLength={40} list="labels" placeholder="A label, new or not" aria-label="Label" autoComplete="off" />
                  <datalist id="labels">
                    {labels.filter((l) => !task.labels.some((x) => x.id === l.id)).map((l) => (
                      <option key={l.id} value={l.name} />
                    ))}
                  </datalist>
                  <button>Add</button>
                </ActionForm>
              )}
            </section>
          )}
          <section className="block" aria-labelledby="remind-h">
            <h2 id="remind-h">Reminders</h2>
            {reminders.length > 0 && (
              <ul className="linked">
                {reminders.map((r) => (
                  <li key={r.id}>
                    {remindLabel(r.before!)}{" "}
                    <span className="note">{r.givenAt ? "gone by" : r.remindAt ? fullDate(r.remindAt, tz, clock) : isFinished(task.status) ? "" : "needs a due date"}</span>{" "}
                    {canEdit && (
                      <ActionButton action={removeReminder.bind(null, id, r.id)} className="linky" aria-label={`Remove the reminder ${remindLabel(r.before!).toLowerCase()}`}>
                        Remove
                      </ActionButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {canEdit && reminders.length < REMINDERS_MOST && (
              <ActionForm action={addReminder.bind(null, id)} className="aside__add">
                <select name="before" aria-label="When to remind">
                  {REMIND_BEFORE.filter((b) => !reminders.some((r) => r.before === b)).map((b) => (
                    <option key={b} value={b}>
                      {remindLabel(b)}
                    </option>
                  ))}
                </select>
                <button>Add</button>
              </ActionForm>
            )}
            <p className="note">
              {task.assigneeName ? "They go to whoever has the task" : "They go to whoever has the task, or whoever made it while nobody does"}
              {task.dueOn && !task.dueTime ? `, counted from ${sayTime(DEFAULT_DUE_TIME, clock)} on the day.` : "."}
            </p>
            {!isFinished(task.status) &&
              (later ? (
                <p className="note">
                  You&apos;ll be reminded {fullDate(later, tz, clock)}.{" "}
                  <ActionButton action={dontRemind.bind(null, id)} className="linky">
                    Don&apos;t
                  </ActionButton>
                </p>
              ) : (
                <details className="edit">
                  <summary>Remind me later</summary>
                  <ActionForm action={remindLater.bind(null, id)} className="fields">
                    {SNOOZES.map((z) => (
                      <button key={z.id} name="until" value={z.id} formNoValidate>
                        {z.label}
                      </button>
                    ))}
                    <label>
                      Or at
                      <input type="datetime-local" name="at" min={localInput(now, tz)} max={`${addDays(dayOf(now, tz), 364)}T00:00`} required />
                    </label>
                    <button>Remind me then</button>
                  </ActionForm>
                </details>
              ))}
          </section>
          <Focus taskId={id} tz={tz} now={now} spans={focus.map(({ id, startedAt, minutes, endedAt }) => ({ id, startedAt, minutes, endedAt }))} elsewhere={focusing && focusing.focus.taskId !== id ? focusing.title : null} />
          <PlanButton about={`task:${id}`} on={onPlan} />
          {task.isPrivate ? (
            <section className="block" aria-labelledby="seen-h">
              <h2 id="seen-h">Who can see this</h2>
              <p className="note">Only you, with its subtasks and files. Admins can&apos;t either.</p>
              {canEdit && !parent?.isPrivate && (
                <div className="inline">
                  <ActionButton action={setTaskPrivate.bind(null, id, false, false)} confirm={`Open “${task.title}” to everyone in the workspace? They'll see its description, discussion and files.`}>
                    Open to everyone
                  </ActionButton>
                  {shut > 0 && (
                    <ActionButton action={setTaskPrivate.bind(null, id, false, true)} confirm={`Open “${task.title}” and everything inside it to everyone in the workspace? They'll see the descriptions, discussions and files.`}>
                      With its subtasks
                    </ActionButton>
                  )}
                </div>
              )}
              {parent?.isPrivate && <p className="note">It&apos;s part of a private task. Open that one to share this.</p>}
            </section>
          ) : (
            <>
              <Sharing session={session} about={{ kind: "task", id }} seen={seen} />
              {canEdit && mine && (
                <ActionButton action={setTaskPrivate.bind(null, id, true)} className="quiet" {...(subtasks.length ? { confirm: "Make this private, with its subtasks? Nobody else will see them." } : {})}>
                  Make private
                </ActionButton>
              )}
            </>
          )}
          {((canEdit && isShown(chosenApps(session), "pulls")) || pulls.length > 0) && (
            <section className="block" aria-labelledby="pulls-h">
              <h2 id="pulls-h">Pull requests</h2>
              {pulls.length > 0 && (
                <ul className="pulls">
                  {pulls.map((p) => (
                    <li key={p.id}>
                      <a href={p.ref.href} target="_blank" rel="noopener noreferrer">
                        {p.ref.title}
                      </a>{" "}
                      <PullMark it={p.ref} />
                      {canEdit && p.attached && (
                        <ActionButton action={detachPull.bind(null, id, p.id)} className="linky" aria-label={`Take off ${p.ref.title}`}>
                          Take off
                        </ActionButton>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {canEdit && (
                <ActionForm action={attachPull.bind(null, id)} reset className="aside__add">
                  <input name="address" type="url" required placeholder="https://github.com/…/pull/12" aria-label="Address of a pull request" autoComplete="off" />
                  <button>Add</button>
                </ActionForm>
              )}
            </section>
          )}
          <Linked items={linked.filter((l) => l.kind !== "pull")} />
          <Mute session={session} about={{ kind: "task", id }} />
          {(role === "admin" || (canEdit && task.createdBy === session.user.id)) && (
            <ActionButton action={deleteTask.bind(null, id)} className="quiet danger" confirm="Delete this task and its discussion? This can't be undone.">
              Delete task
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
