import { isFinished, PRIORITIES, TASK_STATUS_LABEL, TASK_STATUSES } from "@platform/team/model";
import { formatRepeatRule, REPEAT_FREQUENCIES } from "@platform/team/tasks";
import type { Metadata } from "next";
import Link from "@/components/link";
import { Approved } from "@/components/approved";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Mute } from "@/components/mute";
import { Discussion, Linked, PeopleOptions, TaskMark } from "@/components/record";
import { PullMark } from "@/components/pull-link";
import { Rich } from "@/components/rich";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { addSubtask, commentOnTask, deleteTask, moveTask, updateTask } from "../actions";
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
  const [{ task, history, linked, subtasks, parent }, projects, tz, pulls] = await Promise.all([orNotFound(team().tasks.get(session, id)), team().tasks.projects(session), timeZone(), orNotFound(team().github.ofTask(session, id))]);
  const onPlan = await team().day.has(session, { kind: "task", id }, dayOf(new Date(), tz));
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const update = updateTask.bind(null, id);
  const approvals = await team().assistant.approvals(session, "task", [id]);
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
        {task.ref} <SeenByBadge seen={{ everyone: true }} />
      </p>
      <h1 className="titled">
        <TaskMark status={task.status} /> {task.title} {task.repeatRule && <span className="kind" title={formatRepeatRule(task.repeatRule)}>↻ {formatRepeatRule(task.repeatRule)}</span>}
      </h1>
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
                <MentionInput name="body" label="Description" showLabel defaultValue={task.body} rows={8} attach="shared" />
                <button>Save</button>
              </ActionForm>
            </details>
          )}
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={canEdit} members={members} comment={commentOnTask.bind(null, id)} attach={canEdit ? "shared" : undefined} />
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
                  <PeopleOptions members={members} />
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
              <label>
                Due
                <input name="due" type="date" defaultValue={task.dueOn ?? ""} />
              </label>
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
          <PlanButton about={`task:${id}`} on={onPlan} />
          <Sharing session={session} about={{ kind: "task", id }} seen={{ everyone: true }} />
          {(canEdit || pulls.length > 0) && (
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
