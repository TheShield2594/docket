import { isFinished, PRIORITIES } from "@platform/team/model";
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

export const metadata: Metadata = { title: "Tasks" };
type Search = Record<string, string | undefined>;

export default async function TasksPage({ searchParams }: { searchParams: Promise<Search> }) {
  const session = await requireSession();
  const p = await searchParams;
  const board = p.view === "board";
  const finished = p.finished === "1";
  const [tasks, projects, tz] = await Promise.all([
    orNotFound(team().tasks.list(session, { assignee: p.assignee || undefined, projectId: p.project || undefined, finished: finished || board, q: p.q })),
    team().tasks.projects(session),
    timeZone(),
  ]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const today = dayOf(new Date(), tz);
  const project = projects.find((x) => x.id === p.project);
  const href = (change: Search) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ view: p.view, assignee: p.assignee, project: p.project, finished: p.finished, q: p.q, ...change })) if (v) q.set(k, v);
    return q.size ? `/tasks?${q}` : "/tasks";
  };

  return (
    <div className={board ? "page page--wide" : "page"}>
      <header className="bar">
        <h1>{project?.name ?? "Tasks"}</h1>
        <nav aria-label="Whose tasks" className="tabs">
          <Link href={href({ assignee: undefined })} aria-current={p.assignee ? undefined : "page"}>
            Everyone&apos;s
          </Link>
          <Link href={href({ assignee: "me" })} aria-current={p.assignee === "me" ? "page" : undefined}>
            Mine
          </Link>
          <Link href={href({ assignee: "none" })} aria-current={p.assignee === "none" ? "page" : undefined}>
            Unassigned
          </Link>
        </nav>
        <nav aria-label="Layout" className="tabs push">
          <Link href={href({ view: undefined })} aria-current={board ? undefined : "page"}>
            List
          </Link>
          <Link href={href({ view: "board" })} aria-current={board ? "page" : undefined}>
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
              <Link href={href({ project: undefined })} aria-current={p.project ? undefined : "page"}>
                All
              </Link>
            </li>
            {projects.map((x) => (
              <li key={x.id}>
                <Link href={href({ project: x.id })} aria-current={x.id === p.project ? "page" : undefined}>
                  {x.name} <span className="count">{x.open}</span>
                </Link>
              </li>
            ))}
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
        </aside>

        <div>
          {canEdit && !board && (
            <ActionForm action={addTask} reset className="quick" aria-label="Add a task">
              <input name="title" required maxLength={200} placeholder="Add a task…" aria-label="Title" autoComplete="off" />
              {project && <input type="hidden" name="project" value={project.id} />}
              <select name="assignee" aria-label="Assign to" defaultValue={p.assignee === "me" ? session.user.id : ""}>
                <PeopleOptions members={members} />
              </select>
              <input name="due" type="date" aria-label="Due" />
              <button>Add</button>
            </ActionForm>
          )}
          {board ? (
            <Board
              columns={finished ? ["backlog", "todo", "doing", "done", "cancelled"] : ["backlog", "todo", "doing", "done"]}
              canEdit={canEdit}
              cards={tasks.map((t) => ({ id: t.id, ref: t.ref, title: t.title, status: t.status, priority: t.priority, dueOn: t.dueOn, late: !!t.dueOn && t.dueOn < today && !isFinished(t.status), assigneeName: t.assigneeName }))}
            />
          ) : tasks.length === 0 ? (
            <div className="empty">
              <p>{p.assignee || p.project ? "Nothing matches here." : "No tasks yet. Add one above, or make one from a mail, a message, a note or a form response."}</p>
            </div>
          ) : (
            <ul className="rows">
              {tasks.map((t) => {
                const late = !!t.dueOn && t.dueOn < today && !isFinished(t.status);
                return (
                  <li key={t.id} data-row className="row">
                    <TaskMark status={t.status} />
                    <span className="ref">{t.ref}</span>
                    <Link href={`/tasks/${t.id}`} className="row__main">
                      <span className={isFinished(t.status) ? "row__line is-done" : "row__line"}>{t.title}</span>
                    </Link>
                    {t.priority > 0 && <span className={t.priority === 3 ? "kind is-urgent" : "kind"}>{PRIORITIES[t.priority]}</span>}
                    {t.projectName && !project && <span className="kind hide-s">{t.projectName}</span>}
                    {t.dueOn && <span className={late ? "row__due is-late" : "row__due"}>{late ? "Overdue " : ""}{dayLabel(t.dueOn)}</span>}
                    <span className="row__who">{t.assigneeName ?? "Nobody"}</span>
                    {canEdit && (
                      <ActionButton action={moveTask.bind(null, t.id, isFinished(t.status) ? "todo" : "done")} hotkey="e" className="quiet" aria-label={`${isFinished(t.status) ? "Reopen" : "Done"}: ${t.title}`}>
                        {isFinished(t.status) ? "Reopen" : "Done"}
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="under">
            <Link href={href({ finished: finished ? undefined : "1" })}>{board ? (finished ? "Hide cancelled" : "Show cancelled") : finished ? "Hide finished tasks" : "Show finished tasks"}</Link>
          </p>
        </div>
      </div>
    </div>
  );
}
