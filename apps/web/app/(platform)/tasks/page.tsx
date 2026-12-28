import { isFinished, PRIORITIES, type TaskStatus } from "@platform/team/model";
import { cleanTaskView, formatRepeatRule, groupTasks, isLate, sameTaskView, taskHref, taskViewFrom, type TaskView } from "@platform/team/tasks";
import type { TaskListItem } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { PeopleOptions, TaskMark } from "@/components/record";
import { dayLabel, dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { addProject, addTask, archiveProject, moveTask } from "./actions";
import { Board } from "./board";
import { Filters } from "./tools";

export const metadata: Metadata = { title: "Tasks" };

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const [projects, views, tz] = await Promise.all([team().tasks.projects(session), team().tasks.views(session), timeZone()]);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const saved = views.find((v) => v.id === p.saved);
  const view = taskViewFrom(p) ?? saved?.config ?? cleanTaskView({});
  const board = view.layout === "board";
  const byStatus = board && view.group === "status";
  const today = dayOf(new Date(), tz);
  const tasks = await orNotFound(team().tasks.list(session, { ...view, finished: view.finished || byStatus, today }));
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const people = members.map((m) => ({ id: m.user.id, name: m.user.name }));
  const project = projects.find((x) => x.id === view.projectId);
  const href = (change: Partial<TaskView>) => taskHref(cleanTaskView({ ...view, ...change }), saved?.id);
  const plain = cleanTaskView({ layout: view.layout });
  const presets: [string, TaskView][] = [["Everyone's", plain], ["Mine", { ...plain, assignee: "me" }], ["Unassigned", { ...plain, assignee: "none" }]];

  // On a board every column shows, so there's somewhere to move things to.
  const statuses: TaskStatus[] = view.status ? [view.status] : ["backlog", "todo", "doing", "done", ...(view.finished ? ["cancelled" as const] : [])];
  const groups = groupTasks(
    byStatus ? tasks.filter((t) => statuses.includes(t.status)) : tasks,
    view.group,
    board ? { statuses, priorities: !view.priority, projects: view.projectId ? [] : [...projects, { id: "", name: "No project" }], people: view.assignee ? [] : [...people, { id: "", name: "Nobody" }] } : {},
  );

  const row = (t: TaskListItem) => {
    const late = isLate(t, today);
    return (
      <li key={t.id} data-row className="row">
        <TaskMark status={t.status} />
        <span className="ref">{t.ref}</span>
        <Link href={`/tasks/${t.id}`} className="row__main">
          <span className={isFinished(t.status) ? "row__line is-done" : "row__line"}>{t.title}</span>
        </Link>
        {t.priority > 0 && view.group !== "priority" && <span className={t.priority === 3 ? "kind is-urgent" : "kind"}>{PRIORITIES[t.priority]}</span>}
        {t.repeatRule && <span className="kind" title={formatRepeatRule(t.repeatRule)}>↻ {formatRepeatRule(t.repeatRule)}</span>}
        {t.subtaskTotal > 0 && <span className="kind" title="Subtasks">☑ {t.subtaskDone}/{t.subtaskTotal}</span>}
        {t.projectName && !project && view.group !== "project" && <span className="kind hide-s">{t.projectName}</span>}
        {t.dueOn && <span className={late ? "row__due is-late" : "row__due"}>{late ? "Overdue " : ""}{dayLabel(t.dueOn)}</span>}
        {view.group !== "assignee" && <span className="row__who">{t.assigneeName ?? "Nobody"}</span>}
        {canEdit && (
          <ActionButton action={moveTask.bind(null, t.id, isFinished(t.status) ? "todo" : "done")} hotkey="e" className="quiet" aria-label={`${isFinished(t.status) ? "Reopen" : "Done"}: ${t.title}`}>
            {isFinished(t.status) ? "Reopen" : "Done"}
          </ActionButton>
        )}
      </li>
    );
  };

  return (
    <div className={board ? "page page--wide" : "page"}>
      <header className="bar">
        <h1>{project?.name ?? "Tasks"}</h1>
        <nav aria-label="Views" className="tabs">
          {presets.map(([name, v]) => (
            <Link key={name} href={taskHref(v)} aria-current={!saved && sameTaskView(v, view) ? "page" : undefined}>
              {name}
            </Link>
          ))}
          {views.map((v) => (
            <Link key={v.id} href={taskHref(v.config, v.id)} aria-current={v.id === saved?.id ? "page" : undefined}>
              {v.name}
            </Link>
          ))}
        </nav>
        <nav aria-label="Layout" className="tabs push">
          <Link href={href({ layout: "list", ...(byStatus ? { group: "none" as const } : {}) })} aria-current={board ? undefined : "page"}>
            List
          </Link>
          <Link href={href({ layout: "board" })} aria-current={board ? "page" : undefined}>
            Board
          </Link>
        </nav>
        {canEdit && (
          <Link href={project ? `/tasks/new?project=${project.id}` : "/tasks/new"} className="button button--primary">
            New task
          </Link>
        )}
      </header>

      <div className="with-aside">
        <aside aria-label="Projects" className="aside">
          <h2>Projects</h2>
          <ul>
            <li>
              <Link href={href({ projectId: undefined })} aria-current={view.projectId ? undefined : "page"}>
                All
              </Link>
            </li>
            {projects.map((x) => (
              <li key={x.id}>
                <Link href={href({ projectId: x.id })} aria-current={x.id === view.projectId ? "page" : undefined}>
                  {x.name} <span className="count">{x.open}</span>
                </Link>
              </li>
            ))}
            {projects.length > 0 && (
              <li>
                <Link href={href({ projectId: "none" })} aria-current={view.projectId === "none" ? "page" : undefined}>
                  No project
                </Link>
              </li>
            )}
          </ul>
          {canEdit && (
            <ActionForm action={addProject} reset className="aside__add">
              <input name="name" required maxLength={80} placeholder="New project" aria-label="New project" />
              <button>Add</button>
            </ActionForm>
          )}
          {canEdit && project && (
            <ActionButton action={archiveProject.bind(null, project.id)} className="quiet" confirm={`Archive “${project.name}”? Its tasks stay in All.`}>
              Archive this project
            </ActionButton>
          )}
          {role === "admin" && (
            <p className="under">
              <Link href="/tasks/github">GitHub</Link>
            </p>
          )}
        </aside>

        <div>
          <Filters view={view} saved={saved && { id: saved.id, name: saved.name, config: saved.config, canRemove: role === "admin" || (canEdit && saved.createdBy === session.user.id) }} people={people} canEdit={canEdit} />
          {canEdit && !board && (
            <>
              <ActionForm action={addTask} reset className="quick" aria-label="Add a task">
                <input name="title" required maxLength={200} placeholder="Add a task… e.g. “Call Sam tomorrow !1 #Work every week”" aria-label="Title" autoComplete="off" />
                {project && <input type="hidden" name="project" value={project.id} />}
                <select name="assignee" aria-label="Assign to" defaultValue={view.assignee === "me" ? session.user.id : ""}>
                  <PeopleOptions members={members} />
                </select>
                <input name="due" type="date" aria-label="Due" />
                <button>Add</button>
              </ActionForm>
              <p className="under hint">
                Quick add: <code>today</code> <code>tomorrow</code> <code>next mon</code> <code>Jan 15</code> <code>in 3 days</code> · <code>!1</code>–<code>!3</code> · <code>#Project</code> · <code>every week</code>
              </p>
            </>
          )}
          {board ? (
            <Board
              group={view.group}
              columns={groups.map(({ key, label }) => ({ key, label }))}
              canEdit={canEdit}
              cards={groups.flatMap((g) => g.items.map((t) => ({ id: t.id, ref: t.ref, title: t.title, at: g.key, status: t.status, done: isFinished(t.status), priority: t.priority, dueOn: t.dueOn, late: isLate(t, today), assigneeName: t.assigneeName, projectName: t.projectName, repeatRule: t.repeatRule, subtaskTotal: t.subtaskTotal, subtaskDone: t.subtaskDone })))}
            />
          ) : tasks.length === 0 ? (
            <div className="empty">
              <p>{sameTaskView(view, plain) ? "No tasks yet. Add one above, or make one from a mail, a message, a note or a form response." : "Nothing matches here."}</p>
            </div>
          ) : view.group === "none" ? (
            <ul className="rows">{tasks.map(row)}</ul>
          ) : (
            groups.map((g) => (
              <section key={g.key} className="group" aria-labelledby={`group-${g.key}`}>
                <h2 id={`group-${g.key}`}>
                  {g.label} <span className="count">{g.items.length}</span>
                </h2>
                <ul className="rows">{g.items.map(row)}</ul>
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
