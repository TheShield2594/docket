"use client";

import { PRIORITIES, TASK_STATUS_LABEL, TASK_STATUSES } from "@platform/team/model";
import { cleanTaskView, sameTaskView, taskHref, TASK_DUE, TASK_GROUPS, TASK_SORTS, type TaskView } from "@platform/team/tasks";
import { useRouter } from "next/navigation";
import { useTransition, type ReactNode } from "react";
import { ActionButton, ActionForm } from "@/components/forms";
import { removeTaskView, saveTaskView } from "./actions";

export interface SavedView {
  id: string;
  name: string;
  config: TaskView;
  canRemove: boolean;
}
const options = (all: object) =>
  Object.entries(all).map(([k, label]) => (
    <option key={k} value={k}>
      {label}
    </option>
  ));

/** What's shown and how. It all lives in the address, so a view can be linked to, and saved under a name. */
export function Filters({ view, saved, people, labels, canEdit }: { view: TaskView; saved: SavedView | undefined; people: { id: string; name: string }[]; labels: { id: string; name: string }[]; canEdit: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const go = (change: Record<string, unknown>) => start(() => router.push(taskHref(cleanTaskView({ ...view, ...change }), saved?.id), { scroll: false }));
  const pick = (label: string, field: keyof TaskView, value: string | number | undefined, children: ReactNode) => (
    <label>
      {label}
      <select value={value ?? ""} onChange={(e) => go({ [field]: e.target.value })}>
        {children}
      </select>
    </label>
  );
  const board = view.layout === "board";
  return (
    <section className="filters" aria-label="Filter, sort and group" aria-busy={pending}>
      <form
        role="search"
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: new FormData(e.currentTarget).get("q") });
        }}
      >
        <label>
          Search
          <input type="search" name="q" defaultValue={view.q} key={view.q} placeholder="Title or description" />
        </label>
      </form>
      {pick("Person", "assignee", view.assignee, <><option value="">Anyone</option><option value="me">Me</option><option value="none">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</>)}
      {pick("Status", "status", view.status, <><option value="">Any</option>{TASK_STATUSES.map((s) => <option key={s} value={s}>{TASK_STATUS_LABEL[s]}</option>)}</>)}
      {pick("Priority", "priority", view.priority, <><option value="">Any</option>{PRIORITIES.map((p, i) => i > 0 && <option key={p} value={i}>{i === 3 ? p : `${p} or above`}</option>)}</>)}
      {pick("Due", "due", view.due, <><option value="">Any time</option>{options(TASK_DUE)}</>)}
      {(labels.length > 0 || view.label) && pick("Label", "label", view.label, <><option value="">Any</option>{view.label && !labels.some((l) => l.id === view.label) && <option value={view.label}>A deleted label</option>}{labels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}</>)}
      {pick("Sort by", "sort", view.sort, options(TASK_SORTS))}
      {pick(board ? "Columns" : "Group by", "group", view.group, options(board ? { ...TASK_GROUPS, none: undefined } : TASK_GROUPS))}
      <label className="check">
        <input type="checkbox" checked={view.finished ?? false} onChange={(e) => go({ finished: e.target.checked })} /> {board && view.group === "status" ? "Cancelled" : "Finished"}
      </label>
      {canEdit && (
        <div className="filters__save">
          {saved && !sameTaskView(view, saved.config) && <ActionButton action={saveTaskView.bind(null, saved.id, view)}>Save changes to “{saved.name}”</ActionButton>}
          <details className="pop">
            <summary>Save as a view</summary>
            <div className="pop__body">
              <ActionForm action={saveTaskView.bind(null, undefined, view)} className="fields">
                <label>
                  Name
                  <input name="name" required maxLength={80} autoComplete="off" placeholder="This week, by person" />
                </label>
                <p className="note">Everyone in the workspace can use it. “Me” in it means whoever is looking.</p>
                <button>Save</button>
              </ActionForm>
            </div>
          </details>
          {saved?.canRemove && (
            <ActionButton action={removeTaskView.bind(null, saved.id)} className="quiet" confirm={`Delete the view “${saved.name}”? Its tasks stay.`}>
              Delete view
            </ActionButton>
          )}
        </div>
      )}
    </section>
  );
}
