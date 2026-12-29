import { isFinished, PRIORITIES, type TaskStatus } from "@platform/team/model";
import { cleanTaskView, formatRepeatRule, groupTasks, isLate, sameTaskView, taskHref, taskViewFrom, type TaskView } from "@platform/team/tasks";
import type { TaskListItem } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { PeopleOptions, TaskMark } from "@/components/record";
import { dayLabel, dayOf } from "@/lib/dates";
import { dueTime } from "./due";
import { orNotFound, requireSession } from "@/lib/guard";
import { isShown } from "@/lib/menu";
import { auth, chosenApps, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { addProject, addSection, addTask, archiveProject, moveSection, moveTask, removeLabel, removeSection, renameLabel, renameSection } from "./actions";
import { Board } from "./board";
import { OwnOrder } from "./own-order";
import { Filters } from "./tools";

export const metadata: Metadata = { title: "Tasks" };

export default async function TasksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const [projects, views, allSections, labels, tz] = await Promise.all([team().tasks.projects(session), team().tasks.views(session), team().tasks.sections(session), team().tasks.labels(session), timeZone()]);
  const clock = await hourClock();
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
  const sections = allSections.filter((x) => !view.projectId || x.projectId === view.projectId);
  const byHand = !board && view.sort === "manual";
  const href = (change: Partial<TaskView>) => taskHref(cleanTaskView({ ...view, ...change }), saved?.id);
  const plain = cleanTaskView({ layout: view.layout });
  const presets: [string, TaskView][] = [["Everyone's", plain], ["Mine", { ...plain, assignee: "me" }], ["Unassigned", { ...plain, assignee: "none" }]];

  // On a board every column shows, so there's somewhere to move things to.
  const statuses: TaskStatus[] = view.status ? [view.status] : ["backlog", "todo", "doing", "done", ...(view.finished ? ["cancelled" as const] : [])];
  const groups = groupTasks(
    byStatus ? tasks.filter((t) => statuses.includes(t.status)) : tasks,
    view.group,
    // Sections show when they're empty too, for the same reason.
    board || view.group === "section" ? { sections: board || project ? [{ id: "", name: "No section" }, ...sections.map((x) => ({ id: x.id, name: project ? x.name : `${x.projectName}: ${x.name}` }))] : sections.map((x) => ({ id: x.id, name: `${x.projectName}: ${x.name}` })).filter((x) => tasks.some((t) => t.sectionId === x.id)), statuses, priorities: !view.priority, projects: view.projectId ? [] : [...projects, { id: "", name: "No project" }], people: view.assignee ? [] : [...people, { id: "", name: "Nobody" }] } : {},
  );

  const row = (t: TaskListItem) => {
    const late = isLate(t, today);
    return (
      <>
        <TaskMark status={t.status} />
        <span className="ref">{t.ref}</span>
        <Link href={`/tasks/${t.id}`} className="row__main">
          <span className={isFinished(t.status) ? "row__line is-done" : "row__line"}>{t.title}</span>
        </Link>
        {t.priority > 0 && view.group !== "priority" && <span className={t.priority === 3 ? "kind is-urgent" : "kind"}>{PRIORITIES[t.priority]}</span>}
        {t.isPrivate && <span className="kind">only you</span>}
        {t.repeatRule && <span className="kind" title={formatRepeatRule(t.repeatRule)}>↻ {formatRepeatRule(t.repeatRule)}</span>}
        {t.subtaskTotal > 0 && <span className="kind" title="Subtasks">☑ {t.subtaskDone}/{t.subtaskTotal}</span>}
        {t.labels.map((l) => (
          <Link key={l.id} href={href({ label: l.id })} className="kind tasklabel hide-s" title={`Only tasks labelled ${l.name}`}>
            {l.name}
          </Link>
        ))}
        {t.projectName && !project && view.group !== "project" && view.group !== "section" && <span className="kind hide-s">{t.projectName}</span>}
        {t.dueOn && <span className={late ? "row__due is-late" : "row__due"}>{late ? "Overdue " : ""}{dayLabel(t.dueOn)}{t.dueTime && ` ${dueTime(t, tz, clock)}`}</span>}
        {view.group !== "assignee" && <span className="row__who">{t.assigneeName ?? "Nobody"}</span>}
        {canEdit && (
          <ActionButton action={moveTask.bind(null, t.id, isFinished(t.status) ? "todo" : "done")} hotkey="e" className="quiet" aria-label={`${isFinished(t.status) ? "Reopen" : "Done"}: ${t.title}`}>
            {isFinished(t.status) ? "Reopen" : "Done"}
          </ActionButton>
        )}
      </>
    );
  };
  const rows = (list: TaskListItem[]) => (
    <ul className="rows">
      {list.map((t) => (
        <li key={t.id} data-row className="row">
          {row(t)}
        </li>
      ))}
    </ul>
  );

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
          {project && (canEdit || sections.length > 0) && (
            <>
              <h2>Sections</h2>
              {sections.length > 0 && view.group !== "section" && (
                <ul>
                  <li>
                    <Link href={href({ group: "section", sort: "manual" })}>Show by section</Link>
                  </li>
                </ul>
              )}
              {canEdit &&
                sections.map((x, i) => (
                  <details key={x.id} className="edit">
                    <summary>{x.name}</summary>
                    <div className="fields">
                      <ActionForm action={renameSection.bind(null, x.id)} className="aside__add" key={x.name}>
                        <input name="name" required maxLength={80} defaultValue={x.name} aria-label={`Rename ${x.name}`} autoComplete="off" />
                        <button>Save</button>
                      </ActionForm>
                      <div>
                        <ActionButton action={moveSection.bind(null, x.id, -1)} className="quiet" disabled={i === 0} aria-label={`Move ${x.name} up`}>
                          ↑
                        </ActionButton>
                        <ActionButton action={moveSection.bind(null, x.id, 1)} className="quiet" disabled={i === sections.length - 1} aria-label={`Move ${x.name} down`}>
                          ↓
                        </ActionButton>
                        <ActionButton action={removeSection.bind(null, x.id)} className="quiet danger" confirm={`Delete the section “${x.name}”? Its tasks stay in the project.`}>
                          Delete
                        </ActionButton>
                      </div>
                    </div>
                  </details>
                ))}
              {canEdit && (
                <ActionForm action={addSection.bind(null, project.id)} reset className="aside__add">
                  <input name="name" required maxLength={80} placeholder="New section" aria-label="New section" autoComplete="off" />
                  <button>Add</button>
                </ActionForm>
              )}
            </>
          )}
          {labels.length > 0 && (
            <>
              <h2>Labels</h2>
              <ul>
                {labels.map((l) => (
                  <li key={l.id}>
                    <Link href={href({ label: l.id === view.label ? undefined : l.id })} aria-current={l.id === view.label ? "page" : undefined}>
                      {l.name} <span className="count">{l.open}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              {canEdit && labels.filter((l) => l.id === view.label).map((l) => (
                <details key={l.id} className="edit">
                  <summary>Change “{l.name}”</summary>
                  <div className="fields">
                    <ActionForm action={renameLabel.bind(null, l.id)} className="aside__add" key={l.name}>
                      <input name="name" required maxLength={40} defaultValue={l.name} aria-label="Label" autoComplete="off" />
                      <button>Save</button>
                    </ActionForm>
                    <ActionButton action={removeLabel.bind(null, l.id)} className="quiet danger" confirm={`Delete the label “${l.name}”? It comes off every task. The tasks stay.`}>
                      Delete label
                    </ActionButton>
                  </div>
                </details>
              ))}
            </>
          )}
          {canEdit && project && (
            <ActionButton action={archiveProject.bind(null, project.id)} className="quiet" confirm={`Archive “${project.name}”? Its tasks stay in All.`}>
              Archive this project
            </ActionButton>
          )}
          {role === "admin" && isShown(chosenApps(session), "pulls") && (
            <p className="under">
              <Link href="/tasks/github">GitHub</Link>
            </p>
          )}
        </aside>

        <div>
          <Filters view={view} saved={saved && { id: saved.id, name: saved.name, config: saved.config, canRemove: role === "admin" || (canEdit && saved.createdBy === session.user.id) }} people={people} labels={labels} canEdit={canEdit} />
          {canEdit && !board && (
            <>
              <ActionForm action={addTask} reset className="quick" aria-label="Add a task">
                <input name="title" required maxLength={200} placeholder="Add a task… e.g. “Call Sam tomorrow !1 #Work every week”" aria-label="Title" autoComplete="off" />
                {project && <input type="hidden" name="project" value={project.id} />}
                <select name="assignee" aria-label="Assign to" defaultValue={view.assignee === "me" ? session.user.id : ""}>
                  <PeopleOptions members={members} />
                </select>
                <input name="due" type="date" aria-label="Due" />
                <input name="time" type="time" aria-label="Due time" />
                <label className="check" title="Nobody else will see it, admins included">
                  <input type="checkbox" name="private" /> Only me
                </label>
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
              cards={groups.flatMap((g) => g.items.map((t) => ({ id: t.id, ref: t.ref, title: t.title, isPrivate: t.isPrivate, at: g.key, status: t.status, done: isFinished(t.status), priority: t.priority, dueOn: t.dueOn, late: isLate(t, today), assigneeName: t.assigneeName, projectName: t.projectName, dueTime: dueTime(t, tz, clock), labels: t.labels.map((l) => l.name), repeatRule: t.repeatRule, subtaskTotal: t.subtaskTotal, subtaskDone: t.subtaskDone })))}
            />
          ) : tasks.length === 0 && !(project && view.group === "section" && sections.length > 0) ? (
            <div className="empty">
              <p>{sameTaskView(view, plain) ? "No tasks yet. Add one above, or make one from a mail, a message, a note or a form response." : "Nothing matches here."}</p>
            </div>
          ) : byHand ? (
            <OwnOrder group={view.group} canEdit={canEdit} headings={groups.map(({ key, label }) => ({ key, label }))} items={groups.flatMap((g) => g.items.map((t) => ({ id: t.id, title: t.title, at: g.key, fixed: isFinished(t.status), row: row(t) })))} />
          ) : view.group === "none" ? (
            rows(tasks)
          ) : (
            groups.map((g) => (
              <section key={g.key} className="group" aria-labelledby={`group-${g.key}`}>
                <h2 id={`group-${g.key}`}>
                  {g.label} <span className="count">{g.items.length}</span>
                </h2>
                {rows(g.items)}
              </section>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
