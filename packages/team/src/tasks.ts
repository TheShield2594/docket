/** Ways of looking at tasks. Used by the server, the page and saved views. No Node or database imports. */
import { isFinished, PRIORITIES, TASK_STATUS_LABEL, TASK_STATUSES, type TaskStatus } from "./model";

export { parseQuickTask, type ParsedQuickTask, type QuickTaskOptions, type QuickTaskProject } from "./task-input";
export {
  formatRepeatRule,
  nextDueOn,
  normalizeRepeatRule,
  parseRepeatRule,
  REPEAT_FREQUENCIES,
  type RepeatFrequency,
  type RepeatRule,
} from "./task-repeat";

export { DEFAULT_DUE_TIME, isTime, REMIND_BEFORE, REMINDERS_MOST, reminderAt, remindLabel } from "./task-remind";
export { breakAfter, FOCUS_DEFAULT, FOCUS_MINUTES, focusEnd, focusLeft, focusSpent } from "./focus";

/** Tasks can be nested this many levels deep, root included. */
export const TASK_DEPTH = 3;

export interface TaskParentLink {
  id: string;
  parentId: string | null;
}

/**
 * Whether `taskId` can be put under `parentId` without making a cycle or going
 * deeper than `maxDepth` levels (the root counts as one). A missing task is
 * treated as a new one with no children yet; a missing parent is refused.
 */
export function canParentTask(taskId: string | null | undefined, parentId: string | null | undefined, tasks: readonly TaskParentLink[], maxDepth = TASK_DEPTH): boolean {
  if (!parentId) return true;
  if (taskId && taskId === parentId) return false;
  const byId = new Map(tasks.map((t) => [t.id, t]));
  if (!byId.has(parentId)) return false;

  // Depth of the new parent, counting the root as one. Walking up also catches
  // putting a task under one of its own descendants.
  let parentDepth = 0;
  const seen = new Set<string>();
  for (let at: string | null = parentId; at; ) {
    if (seen.has(at)) return false;
    seen.add(at);
    if (taskId && at === taskId) return false;
    const row = byId.get(at);
    if (!row) return false;
    parentDepth++;
    if (parentDepth > maxDepth) return false;
    at = row.parentId;
  }

  // Height of the moved task's own subtree, counting the task as one.
  let height = 1;
  if (taskId) {
    const children = new Map<string, string[]>();
    for (const row of tasks) {
      if (!row.parentId) continue;
      const list = children.get(row.parentId);
      if (list) list.push(row.id);
      else children.set(row.parentId, [row.id]);
    }
    let level = [taskId];
    const visited = new Set(level);
    while (level.length) {
      const next: string[] = [];
      for (const id of level) for (const child of children.get(id) ?? []) if (!visited.has(child)) { visited.add(child); next.push(child); }
      if (!next.length) break;
      height++;
      if (height > maxDepth) return false;
      level = next;
    }
  }
  return parentDepth + height <= maxDepth;
}

export interface TaskProgress {
  total: number;
  done: number;
  open: number;
  percent: number;
}

/** How many checklist items are finished, accepting either task rows or simple flags. */
export function taskProgress(items: readonly ({ status?: TaskStatus | undefined; done?: boolean | undefined } | null | undefined)[]): TaskProgress {
  let total = 0;
  let done = 0;
  for (const item of items) {
    if (!item) continue;
    total++;
    if (typeof item.done === "boolean" ? item.done : item.status ? isFinished(item.status) : false) done++;
  }
  return { total, done, open: total - done, percent: total ? Math.round((done / total) * 100) : 0 };
}

export const TASK_SORTS = { priority: "Priority", due: "Due date", updated: "Last changed", created: "Newest", title: "Title", manual: "Own order" } as const;
export type TaskSort = keyof typeof TASK_SORTS;
export const TASK_GROUPS = { none: "Nothing", status: "Status", project: "Project", section: "Section", assignee: "Person", priority: "Priority" } as const;
export type TaskGroup = keyof typeof TASK_GROUPS;
export const TASK_DUE = { late: "Overdue", week: "Within a week", none: "No date" } as const;
export type TaskDue = keyof typeof TASK_DUE;

export interface TaskView {
  layout: "list" | "board";
  /** "me", "none" or a user ID. */
  assignee?: string | undefined;
  /** "none" or a project ID. */
  projectId?: string | undefined;
  status?: TaskStatus | undefined;
  /** This or more urgent. */
  priority?: number | undefined;
  due?: TaskDue | undefined;
  /** A label's ID. */
  label?: string | undefined;
  q?: string | undefined;
  /** Includes finished tasks. On a board by status, cancelled ones. */
  finished?: boolean | undefined;
  sort: TaskSort;
  /** Headings in a list, columns on a board. A board without one goes by status. */
  group: TaskGroup;
}

const has = <T extends object>(o: T, k: unknown): k is keyof T => typeof k === "string" && Object.hasOwn(o, k);
const short = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Keeps what makes sense, whoever it came from. */
export function cleanTaskView(raw: Partial<Record<keyof TaskView, unknown>>): TaskView {
  const layout = raw.layout === "board" ? "board" : "list";
  const priority = Number(raw.priority);
  const group = has(TASK_GROUPS, raw.group) ? raw.group : "none";
  const v: TaskView = {
    layout,
    assignee: short(raw.assignee, 64),
    projectId: short(raw.projectId, 64),
    status: (TASK_STATUSES as readonly unknown[]).includes(raw.status) ? (raw.status as TaskStatus) : undefined,
    priority: Number.isInteger(priority) && priority > 0 && priority < PRIORITIES.length ? priority : undefined,
    due: has(TASK_DUE, raw.due) ? raw.due : undefined,
    label: short(raw.label, 64),
    q: short(raw.q, 200),
    finished: raw.finished === true || raw.finished === "1" || undefined,
    sort: has(TASK_SORTS, raw.sort) ? raw.sort : "priority",
    group: layout === "board" && group === "none" ? "status" : group,
  };
  // The same view always has the same shape, so two can be compared.
  for (const k of Object.keys(v) as (keyof TaskView)[]) if (v[k] === undefined) delete v[k];
  return v;
}

type Params = Record<string, string | undefined>;

/** The view the address asks for, or nothing if it asks for none. */
export function taskViewFrom(p: Params): TaskView | undefined {
  const raw = { layout: p.view, assignee: p.assignee, projectId: p.project, status: p.status, priority: p.priority, due: p.due, label: p.label, q: p.q, finished: p.finished, sort: p.sort, group: p.group };
  return Object.values(raw).some(Boolean) ? cleanTaskView(raw) : undefined;
}

/** The address for a view, on top of the saved one it started from. */
export function taskHref(v: TaskView, savedId?: string): string {
  const q = new URLSearchParams({ view: v.layout });
  const extra = { assignee: v.assignee, project: v.projectId, status: v.status, priority: v.priority, due: v.due, label: v.label, q: v.q, finished: v.finished && "1", sort: v.sort === "priority" ? undefined : v.sort, group: v.group === "none" ? undefined : v.group, saved: savedId };
  for (const [k, x] of Object.entries(extra)) if (x) q.set(k, String(x));
  return `/tasks?${q}`;
}

export const sameTaskView = (a: TaskView, b: TaskView): boolean => taskHref(a) === taskHref(b);

export interface Grouped<T> {
  key: string;
  label: string;
  items: T[];
}
interface Groupable {
  status: TaskStatus;
  priority: number;
  projectId: string | null;
  projectName: string | null;
  sectionId?: string | null;
  sectionName?: string | null;
  assigneeId: string | null;
  assigneeName: string | null;
}

/** Splits tasks into groups, in a sensible order. `also` are groups to show even when they're empty. */
export function groupTasks<T extends Groupable>(items: T[], group: TaskGroup, also: { projects?: { id: string; name: string }[]; /** In their own order, which they're kept in. */ sections?: { id: string; name: string }[]; people?: { id: string; name: string }[]; statuses?: readonly TaskStatus[]; priorities?: boolean } = {}): Grouped<T>[] {
  if (group === "none") return [{ key: "", label: "", items }];
  const groups = new Map<string, Grouped<T>>();
  const add = (key: string, label: string) => groups.get(key) ?? groups.set(key, { key, label, items: [] }).get(key)!;
  if (group === "status") for (const s of also.statuses ?? []) add(s, TASK_STATUS_LABEL[s]);
  if (group === "priority" && also.priorities) for (const p of [3, 2, 1, 0]) add(String(p), PRIORITIES[p]!);
  for (const p of (group === "project" && also.projects) || []) add(p.id, p.name);
  for (const p of (group === "section" && also.sections) || []) add(p.id, p.name);
  for (const p of (group === "assignee" && also.people) || []) add(p.id, p.name);
  for (const t of items) {
    if (group === "status") add(t.status, TASK_STATUS_LABEL[t.status]).items.push(t);
    else if (group === "priority") add(String(t.priority), PRIORITIES[t.priority]!).items.push(t);
    else if (group === "project") add(t.projectId ?? "", t.projectName ?? "No project").items.push(t);
    else if (group === "section") add(t.sectionId ?? "", t.sectionId ? `${t.projectName}: ${t.sectionName}` : "No section").items.push(t);
    else add(t.assigneeId ?? "", t.assigneeName ?? "Nobody").items.push(t);
  }
  const out = [...groups.values()];
  if (group === "status") return out.sort((a, b) => TASK_STATUSES.indexOf(a.key as TaskStatus) - TASK_STATUSES.indexOf(b.key as TaskStatus));
  if (group === "priority") return out.sort((a, b) => Number(b.key) - Number(a.key));
  if (group === "section") {
    const order = new Map((also.sections ?? []).map((x, i) => [x.id, i]));
    return out.sort((a, b) => Number(!!a.key) - Number(!!b.key) || (order.get(a.key) ?? order.size) - (order.get(b.key) ?? order.size) || a.label.localeCompare(b.label));
  }
  // What's in no project, or nobody's, comes last.
  return out.sort((a, b) => Number(!a.key) - Number(!b.key) || a.label.localeCompare(b.label));
}

export const isLate = (t: { dueOn: string | null; status: TaskStatus }, today: string): boolean => !!t.dueOn && t.dueOn < today && !isFinished(t.status);
