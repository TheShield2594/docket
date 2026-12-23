import { PRIORITIES, TASK_STATUS_LABEL, TASK_STATUSES } from "@platform/team/model";
import type { Metadata } from "next";
import Link from "@/components/link";
import { Approved } from "@/components/approved";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Discussion, Linked, PeopleOptions, TaskMark } from "@/components/record";
import { Rich } from "@/components/rich";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { commentOnTask, deleteTask, updateTask } from "../actions";

type Props = { params: Promise<{ taskId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { task } = await orNotFound(team().tasks.get(await requireSession(), (await params).taskId));
  return { title: `${task.ref} ${task.title}` };
}

export default async function TaskPage({ params }: Props) {
  const session = await requireSession();
  const { taskId: id } = await params;
  const [{ task, history, linked }, projects, tz] = await Promise.all([orNotFound(team().tasks.get(session, id)), team().tasks.projects(session), timeZone()]);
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
        / {task.ref} <SeenByBadge seen={{ everyone: true }} />
      </p>
      <h1 className="titled">
        <TaskMark status={task.status} /> {task.title}
      </h1>
      <div className="record">
        <div className="record__main">
          <Approved list={approvals.get(id)} tz={tz} />
          {task.body ? <Rich text={task.body} /> : <p className="note">No description.</p>}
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
          <Discussion items={history} tz={tz} members={members} comment={commentOnTask.bind(null, id)} attach={canEdit ? "shared" : undefined} />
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
            </fieldset>
          </ActionForm>
          <Sharing session={session} about={{ kind: "task", id }} seen={{ everyone: true }} />
          <Linked items={linked} />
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
