import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from "drizzle-orm";
import { isFinished, LIMITS, TASK_STATUS_LABEL, TASK_STATUSES, type EntityRef, type TaskStatus } from "../model";
import { FOCUS_DEFAULT, FOCUS_MOST, focusEnd, focusSpent } from "../focus";
import { sendAtError } from "../mail-schedule";
import { ORDER_STEP, placeBefore } from "../order";
import { isTime, REMIND_MOST, reminderAt, REMINDERS_MOST } from "../task-remind";
import { cleanTaskView, nextDueOn, normalizeRepeatRule, TASK_DEPTH, type TaskView } from "../tasks";
import { sayTime, validZone } from "../time";
import { outsideText } from "../text/index";
import { like, optional, required, TeamError, type Core, type Pointer, type Tx } from "./core";
import type { Comments } from "./comments";
import { files, labelledTasks, notifications, projects, taskFocus, taskLabels, taskReminders, tasks, taskSections, taskViews, type ProjectRow, type TaskFocusRow, type TaskLabelRow, type TaskReminderRow, type TaskRow, type TaskSectionRow, type TaskViewRow } from "./db/schema";

export interface TaskInput {
  title: string;
  body?: string | undefined;
  status?: string | undefined;
  priority?: number | undefined;
  assigneeId?: string | null | undefined;
  projectId?: string | null | undefined;
  /** The task this one is a checklist item of. */
  parentId?: string | null | undefined;
  /** `YYYY-MM-DD`. */
  dueOn?: string | null | undefined;
  /** `HH:MM`, on the clock in `tz`. Needs a date. */
  dueTime?: string | null | undefined;
  /** Where the person giving the time is. */
  tz?: string | undefined;
  /** A part of the project. Choosing one chooses its project too. */
  sectionId?: string | null | undefined;
  /** Minutes before it's due to remind whoever has it. Only when it's made. */
  reminders?: number[] | undefined;
  /** Canonical repeat rule, or natural text such as "every 2 weeks". */
  repeatRule?: string | null | undefined;
  /** What the task was made from, such as a mail thread. */
  from?: Pointer | undefined;
  /** Only for whoever makes it. Left out, it's as private as what it's part of or made from. */
  isPrivate?: boolean | undefined;
  /** Files of theirs added while writing it, which are then seen by whoever sees the task. */
  uploads?: string[] | undefined;
  /** `YYYY-MM-DD` local date used when completing a recurring task. */
  today?: string | undefined;
}

/** Finished tasks are left out unless asked for, by `finished` or by their status. */
export interface TaskQuery extends Partial<Omit<TaskView, "layout" | "group">> {
  /** Leaves out private ones, the person's own too. */
  onlyOpen?: boolean | undefined;
  /** `YYYY-MM-DD` where the person is. Needed for `due`. */
  today?: string | undefined;
}

export interface TaskListItem extends TaskRow {
  ref: string;
  assigneeName: string | null;
  projectName: string | null;
  sectionName: string | null;
  labels: Label[];
  /** Direct checklist items, and how many of them are finished. */
  subtaskTotal: number;
  subtaskDone: number;
}

export type Label = Pick<TaskLabelRow, "id" | "name">;
type Listed = { t: TaskRow; projectName: string | null; sectionName: string | null };

export const taskRef = (t: Pick<TaskRow, "number">): string => `T-${t.number}`;

function checkDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new TeamError("invalid", "That due date isn't a real date.");
  return value;
}
function checkTime(value: string | null | undefined): string | null {
  if (!value) return null;
  if (!isTime(value)) throw new TeamError("invalid", "That due time isn't a real time.");
  return value;
}
const tooManyReminders = () => new TeamError("invalid", `A task can have ${REMINDERS_MOST} reminders at most.`);
function checkStatus(value: string): TaskStatus {
  if (!(TASK_STATUSES as readonly string[]).includes(value)) throw new TeamError("invalid", `"${value}" isn't a task status.`);
  return value as TaskStatus;
}
function checkPriority(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 3) throw new TeamError("invalid", "Choose a priority from the list.");
  return value;
}

/** Moves a task's reminders along with it. One whose time has gone already isn't given late. Call after its due date, time or status changes. */
export async function moveReminders(tx: Tx, t: TaskRow, now = new Date()): Promise<void> {
  if (t.finishedAt) await tx.delete(taskReminders).where(and(eq(taskReminders.taskId, t.id), isNotNull(taskReminders.userId)));
  for (const r of await tx.select().from(taskReminders).where(and(eq(taskReminders.taskId, t.id), isNull(taskReminders.userId)))) {
    const remindAt = t.finishedAt ? null : reminderAt(t, r.before!);
    // One that's due this moment, and that the worker hasn't got to yet, is left for it.
    if (remindAt?.getTime() !== r.remindAt?.getTime()) await tx.update(taskReminders).set({ remindAt, givenAt: remindAt && remindAt <= now ? now : null }).where(eq(taskReminders.id, r.id));
  }
}
const newReminder = (t: TaskRow, before: number, now: Date) => {
  const remindAt = t.finishedAt ? null : reminderAt(t, before);
  return { id: newId("rmd"), workspaceId: t.workspaceId, taskId: t.id, before, remindAt, givenAt: remindAt && remindAt <= now ? now : null };
};
/** Who may hear of a task, or undefined for everyone. */
export const taskAudience = (t: Pick<TaskRow, "isPrivate" | "createdBy">): string[] | undefined => (t.isPrivate ? [t.createdBy] : undefined);
/** The tasks this person may see: everyone's, and their own private ones. Admins see no more than that. */
export const visibleTasks = (s: Session) => and(eq(tasks.workspaceId, s.workspaceId), or(eq(tasks.isPrivate, false), eq(tasks.createdBy, s.user.id)));
/** After everything else in the order people made. */
const last = (workspaceId: string) => sql<number>`(select coalesce(max(t.position), 0) + ${ORDER_STEP}::float8 from ${tasks} t where t.workspace_id = ${workspaceId})`;

/**
 * Adds the next occurrence for a recurring task that was just completed.
 * Shared by the task editor and the GitHub completion worker; the caller
 * already holds the task's row lock inside its transaction.
 */
export async function addNextOccurrence(
  core: Core,
  tx: Tx,
  s: Session,
  completed: TaskRow,
  o: { today: string; now?: Date | undefined; createdBy?: string | undefined },
): Promise<TaskRow | null> {
  const rule = completed.repeatRule;
  if (!rule) return null;
  const anchor = completed.repeatAnchor ?? completed.dueOn;
  const nextDue = nextDueOn(completed.dueOn, rule, o.today, anchor);
  if (!nextDue) return null;
  const now = o.now ?? new Date();
  const nextId = newId("tsk");
  const [next] = await tx
    .insert(tasks)
    .values({
      id: nextId,
      workspaceId: completed.workspaceId,
      number: await core.nextNumber(tx, s, "task"),
      title: completed.title,
      body: completed.body,
      status: "todo",
      priority: completed.priority,
      assigneeId: completed.assigneeId,
      projectId: completed.projectId,
      sectionId: completed.sectionId,
      // It takes the place of the one before it.
      position: completed.position,
      parentTaskId: completed.parentTaskId,
      dueOn: nextDue,
      dueTime: completed.dueTime,
      dueTz: completed.dueTz,
      repeatRule: rule,
      repeatAnchor: anchor,
      createdBy: completed.isPrivate ? completed.createdBy : (o.createdBy ?? s.user.id),
      isPrivate: completed.isPrivate,
      createdAt: now,
      updatedAt: now,
    })
    .returning();
  const [reminders, labels] = [await tx.select().from(taskReminders).where(and(eq(taskReminders.taskId, completed.id), isNull(taskReminders.userId))), await tx.select().from(labelledTasks).where(eq(labelledTasks.taskId, completed.id))];
  if (reminders.length) await tx.insert(taskReminders).values(reminders.map((r) => newReminder(next!, r.before!, now)));
  if (labels.length) await tx.insert(labelledTasks).values(labels.map((l) => ({ taskId: nextId, labelId: l.labelId })));
  const about = { kind: "task", id: completed.id };
  const nextAbout = { kind: "task", id: nextId };
  await core.log(tx, s, about, "repeated", { from: completed.dueOn, to: nextDue });
  await core.log(tx, s, nextAbout, "created");
  await core.recordText(tx, s, nextAbout, completed.body, nextAbout, true);
  await core.emit(tx, s, "tasks", nextId, taskAudience(next!));
  return next!;
}

export function createTasks(core: Core, comments: Comments) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That task doesn't exist, or you can't see it.");
  const mine = (s: Session, id: string) => and(eq(tasks.id, id), visibleTasks(s));
  const notTheirs = () => new TeamError("invalid", "Only you can see this task, so it can't be someone else's to do. Open it to everyone first.");
  /** `isPrivate` tells it from the task it's about: a private one is nobody else's. */
  const checkHolder = (s: Session, isPrivate: boolean, assigneeId: string | null) => {
    if (isPrivate && assigneeId && assigneeId !== s.user.id) throw notTheirs();
  };
  const ref = (t: TaskRow): EntityRef => ({ kind: "task", id: t.id, title: t.title, detail: `${taskRef(t)} · ${TASK_STATUS_LABEL[t.status]}${t.isPrivate ? " · Only you" : ""}`, isPrivate: t.isPrivate, href: `/tasks/${t.id}`, done: isFinished(t.status), status: t.status });

  core.register({
    kind: "task",
    resolve: async (tx, s, ids) => (await tx.select().from(tasks).where(and(visibleTasks(s), inArray(tasks.id, ids)))).map(ref),
    async search(s, q, limit) {
      const number = /^(?:t-?)?(\d{1,9})$/i.exec(q)?.[1];
      const match = or(ilike(tasks.title, like(q)), ilike(tasks.body, like(q)), number ? eq(tasks.number, Number(number)) : undefined);
      const rows = await db.select().from(tasks).where(and(visibleTasks(s), match)).orderBy(sql`${tasks.finishedAt} IS NOT NULL`, desc(tasks.updatedAt)).limit(limit);
      return rows.map(ref);
    },
    async owner(tx, s, id) {
      const [t] = await tx.select().from(tasks).where(mine(s, id));
      return t?.isPrivate ? t.createdBy : null;
    },
    async read(tx, s, id) {
      const [t] = await tx.select().from(tasks).where(mine(s, id));
      if (!t) return null;
      const said = await comments.history(s, { kind: "task", id });
      const facts = [`${taskRef(t)}: ${t.title}`, `Status: ${TASK_STATUS_LABEL[t.status]}`, `Assigned to: ${core.nameOf(s, t.assigneeId) ?? "nobody"}`, `Due: ${t.dueOn ?? "no date"}${t.dueTime ? ` at ${t.dueTime} (${t.dueTz})` : ""}`];
      return { text: [...facts, "", outsideText(t.body), ...said.flatMap((h) => (h.type === "comment" && !h.row.deletedAt ? [`${h.name}: ${outsideText(h.row.body)}`] : []))].join("\n").trim() };
    },
  });

  async function checkProject(tx: Tx, s: Session, id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    const [p] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), eq(projects.workspaceId, s.workspaceId), isNull(projects.archivedAt)));
    if (!p) throw new TeamError("invalid", "That project doesn't exist.");
    return id;
  }

  const baseItem = (s: Session) => (r: Listed): Omit<TaskListItem, "subtaskTotal" | "subtaskDone" | "labels"> => ({ ...r.t, ref: taskRef(r.t), assigneeName: core.nameOf(s, r.t.assigneeId), projectName: r.projectName, sectionName: r.sectionName });
  const select = () => db.select({ t: tasks, projectName: projects.name, sectionName: taskSections.name }).from(tasks).leftJoin(projects, eq(projects.id, tasks.projectId)).leftJoin(taskSections, eq(taskSections.id, tasks.sectionId));

  async function labelsOf(ids: string[]): Promise<Map<string, Label[]>> {
    const out = new Map<string, Label[]>();
    if (!ids.length) return out;
    const rows = await db.select({ taskId: labelledTasks.taskId, id: taskLabels.id, name: taskLabels.name }).from(labelledTasks).innerJoin(taskLabels, eq(taskLabels.id, labelledTasks.labelId)).where(inArray(labelledTasks.taskId, ids)).orderBy(sql`lower(${taskLabels.name})`);
    for (const { taskId, id, name } of rows) out.set(taskId, [...(out.get(taskId) ?? []), { id, name }]);
    return out;
  }
  async function mustFindSection(tx: Tx, s: Session, id: string): Promise<TaskSectionRow> {
    const [row] = await tx.select().from(taskSections).where(and(eq(taskSections.id, id), eq(taskSections.workspaceId, s.workspaceId)));
    if (!row) throw new TeamError("invalid", "That section doesn't exist any more.");
    return row;
  }
  /** The project and section to put a task in. A section brings its project; another project leaves the section behind. */
  async function checkPlace(tx: Tx, s: Session, to: { projectId?: string | null | undefined; sectionId?: string | null | undefined }, was: { projectId: string | null; sectionId: string | null }): Promise<{ projectId: string | null; sectionId: string | null }> {
    const picked = to.sectionId && to.sectionId !== was.sectionId ? await mustFindSection(tx, s, to.sectionId) : null;
    if (picked && (to.projectId === undefined || (to.projectId || null) === was.projectId || to.projectId === picked.projectId)) {
      return { projectId: picked.projectId === was.projectId ? was.projectId : await checkProject(tx, s, picked.projectId), sectionId: picked.id };
    }
    const wanted = to.projectId === undefined ? was.projectId : to.projectId || null;
    // An unchanged project stays valid even after it's archived.
    const projectId = wanted === was.projectId ? wanted : await checkProject(tx, s, wanted);
    return { projectId, sectionId: projectId === was.projectId && to.sectionId !== null && to.sectionId !== "" ? was.sectionId : null };
  }
  /** One change to the order at a time, so two can't take the same place. */
  const holdOrder = (tx: Tx, s: Session) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`task-order:${s.workspaceId}`}))`);
  const labelName = (name: string) => required(name.replace(/\s+/g, " "), "The label", 40);
  function checkBefore(before: number): number {
    if (!Number.isInteger(before) || before < 0 || before > REMIND_MOST) throw new TeamError("invalid", "Choose when to be reminded from the list.");
    return before;
  }

  async function countsFor(s: Session, ids: string[]): Promise<Map<string, { total: number; done: number }>> {
    const wanted = [...new Set(ids)];
    if (!wanted.length) return new Map();
    const rows = await db
      .select({ parentTaskId: tasks.parentTaskId, status: tasks.status })
      .from(tasks)
      .where(and(visibleTasks(s), inArray(tasks.parentTaskId, wanted)));
    const counts = new Map<string, { total: number; done: number }>();
    for (const r of rows) {
      if (!r.parentTaskId) continue;
      const c = counts.get(r.parentTaskId) ?? { total: 0, done: 0 };
      c.total++;
      if (isFinished(r.status)) c.done++;
      counts.set(r.parentTaskId, c);
    }
    return counts;
  }
  async function listItems(s: Session, rows: Listed[]): Promise<TaskListItem[]> {
    const ids = rows.map((r) => r.t.id);
    const [counts, labels] = await Promise.all([countsFor(s, ids), labelsOf(ids)]);
    return rows.map((r) => {
      const c = counts.get(r.t.id);
      return { ...baseItem(s)(r), labels: labels.get(r.t.id) ?? [], subtaskTotal: c?.total ?? 0, subtaskDone: c?.done ?? 0 };
    });
  }

  function checkRepeat(value: string | null | undefined): string | null {
    if (!value) return null;
    const rule = normalizeRepeatRule(value);
    if (!rule) throw new TeamError("invalid", "Choose how often the task repeats.");
    return rule;
  }

  /** Checks a new parent in this workspace, with no cycles and the depth limit kept. Held, so it can't be made private meanwhile. */
  async function checkParent(tx: Tx, s: Session, taskId: string | null, parentId: string | null | undefined): Promise<{ id: string; isPrivate: boolean } | null> {
    if (!parentId) return null;
    let isPrivate = false;
    if (taskId && parentId === taskId) throw new TeamError("invalid", "A task can't be its own parent.");
    let depth = 0;
    const seen = new Set<string>();
    for (let at: string | null = parentId; at; ) {
      if (seen.has(at)) throw new TeamError("invalid", "That parent is part of a loop.");
      seen.add(at);
      if (taskId && at === taskId) throw new TeamError("invalid", "A task can't go inside itself or one of its subtasks.");
      const [p] = await tx.select({ parentTaskId: tasks.parentTaskId, isPrivate: tasks.isPrivate }).from(tasks).where(at === parentId ? mine(s, at) : and(eq(tasks.id, at), eq(tasks.workspaceId, s.workspaceId))).for("share");
      if (!p) throw new TeamError("invalid", "That parent task doesn't exist.");
      if (at === parentId) isPrivate = p.isPrivate;
      depth++;
      if (depth > TASK_DEPTH) throw new TeamError("invalid", `Subtasks can be ${TASK_DEPTH} levels deep at most.`);
      at = p.parentTaskId;
    }
    let height = 1;
    if (taskId) {
      let level = [taskId];
      while (level.length) {
        const children = await tx.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), inArray(tasks.parentTaskId, level)));
        if (!children.length) break;
        height++;
        if (height > TASK_DEPTH) throw new TeamError("invalid", `Subtasks can be ${TASK_DEPTH} levels deep at most.`);
        level = children.map((c) => c.id);
      }
    }
    if (depth + height > TASK_DEPTH) throw new TeamError("invalid", `Subtasks can be ${TASK_DEPTH} levels deep at most.`);
    return { id: parentId, isPrivate };
  }

  const day = (today: string, days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  function dueFilter(q: TaskQuery) {
    if (q.due === "none") return isNull(tasks.dueOn);
    const today = q.today ?? new Date().toISOString().slice(0, 10);
    if (q.due === "late") return and(lt(tasks.dueOn, today), isNull(tasks.finishedAt));
    return q.due === "week" ? lte(tasks.dueOn, day(today, 7)) : undefined;
  }
  function order(sort: TaskQuery["sort"]) {
    const due = sql`${tasks.dueOn} ASC NULLS LAST, ${tasks.dueTime} ASC NULLS LAST`;
    const by = sort === "due" ? [due, desc(tasks.priority)] : sort === "updated" ? [desc(tasks.updatedAt)] : sort === "created" ? [desc(tasks.createdAt)] : sort === "title" ? [sql`lower(${tasks.title})`] : sort === "manual" ? [asc(tasks.position)] : [desc(tasks.priority), due];
    // Finished ones stay at the end, latest first, whatever the order.
    return [sql`${tasks.finishedAt} DESC NULLS FIRST`, ...by, asc(tasks.number)];
  }

  const openFocus = (s: Session) => and(eq(taskFocus.workspaceId, s.workspaceId), eq(taskFocus.userId, s.user.id), isNull(taskFocus.endedAt));
  async function endFocus(tx: Tx, s: Session, now: Date, id?: string): Promise<TaskFocusRow | null> {
    const [open] = await tx.select().from(taskFocus).where(and(openFocus(s), id ? eq(taskFocus.id, id) : undefined)).for("update");
    if (!open) return null;
    const ended = { ...open, endedAt: focusEnd(open, now) ?? now };
    // One stopped straight away was a slip, and isn't worth keeping.
    if (focusSpent(ended, now) < 1) await tx.delete(taskFocus).where(eq(taskFocus.id, open.id));
    else await tx.update(taskFocus).set({ endedAt: ended.endedAt }).where(eq(taskFocus.id, open.id));
    return ended;
  }

  /** Changes only the fields given. */
  async function change(tx: Tx, s: Session, id: string, patch: Partial<Omit<TaskInput, "from" | "reminders" | "isPrivate" | "uploads">>, localToday?: string): Promise<TaskRow> {
    const [row] = await tx.select().from(tasks).where(mine(s, id)).for("update");
    if (!row) throw notFound();
    const about = { kind: "task", id };
    const set: Partial<TaskRow> = {};
    if (patch.title !== undefined) set.title = required(patch.title, "The title", LIMITS.title);
    if (patch.body !== undefined) set.body = optional(patch.body, "The description", LIMITS.body);
    if (patch.status !== undefined) set.status = checkStatus(patch.status);
    if (patch.priority !== undefined) set.priority = checkPriority(patch.priority);
    if (patch.assigneeId !== undefined) {
      set.assigneeId = core.mustBeMember(s, patch.assigneeId || null);
      checkHolder(s, row.isPrivate, set.assigneeId);
    }
    if (patch.projectId !== undefined || patch.sectionId !== undefined) Object.assign(set, await checkPlace(tx, s, patch, row));
    if (patch.parentId !== undefined && (patch.parentId || null) !== row.parentTaskId) {
      const parent = await checkParent(tx, s, id, patch.parentId);
      if (parent?.isPrivate && !row.isPrivate) throw new TeamError("invalid", "Everyone can see this task, but only you can see the one it would go inside. Make this one private first.");
      set.parentTaskId = parent?.id ?? null;
    }
    if (patch.dueOn !== undefined) {
      set.dueOn = checkDate(patch.dueOn);
      if ((set.dueOn ?? null) !== row.dueOn) set.repeatAnchor = set.dueOn ?? null;
    }
    if (patch.dueTime !== undefined) set.dueTime = checkTime(patch.dueTime);
    const dueOn = set.dueOn === undefined ? row.dueOn : set.dueOn;
    if (!dueOn) {
      if (set.dueTime && set.dueTime !== row.dueTime) throw new TeamError("invalid", "Choose the day it's due as well as the time.");
      set.dueTime = null;
    }
    // A time belongs to the clock of whoever first gave it. It's shown on that one, so changing it keeps it.
    if (dueOn && patch.tz && (!row.dueTz || (set.dueTime && !row.dueTime))) set.dueTz = validZone(patch.tz);
    if (patch.repeatRule !== undefined) {
      set.repeatRule = checkRepeat(patch.repeatRule);
      if (!set.repeatRule) set.repeatAnchor = null;
    }

    const changed = (Object.keys(set) as (keyof typeof set)[]).filter((k) => k !== "repeatAnchor" && k !== "dueTz" && set[k] !== row[k]);
    if (!changed.length) return row;
    if (changed.includes("status")) set.finishedAt = isFinished(set.status!) ? (row.finishedAt ?? new Date()) : null;
    const [updated] = await tx.update(tasks).set({ ...set, updatedAt: new Date() }).where(eq(tasks.id, id)).returning();
    if (changed.some((k) => k === "dueOn" || k === "dueTime" || k === "status") || (set.dueTz && set.dueTz !== row.dueTz)) await moveReminders(tx, updated!);
    for (const k of changed) {
      const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
      // Long text isn't copied into the history, only the fact that it changed.
      await core.log(tx, s, about, k, k === "body" ? {} : { from: text(row[k]), to: text(set[k]) });
    }
    if (changed.includes("body")) await core.recordText(tx, s, about, set.body!);
    if (changed.includes("assigneeId") && set.assigneeId) await core.notify(tx, s, set.assigneeId, "assigned", about, updated!.title);
    await core.emit(tx, s, "tasks", id, taskAudience(updated!));

    // Finishing an open recurring task puts the next occurrence in the list.
    const rule = updated!.repeatRule;
    if (changed.includes("status") && updated!.status === "done" && row.status !== "done" && rule) {
      const today = localToday ?? new Date().toISOString().slice(0, 10);
      await addNextOccurrence(core, tx, s, updated!, { today });
    }
    return updated!;
  }

  async function make(tx: Tx, s: Session, input: TaskInput): Promise<TaskRow> {
    const title = required(input.title, "The title", LIMITS.title);
    const body = optional(input.body, "The description", LIMITS.body);
    const status = checkStatus(input.status || "todo");
    const assigneeId = core.mustBeMember(s, input.assigneeId || null);
    const repeatRule = checkRepeat(input.repeatRule);
    const dueOn = checkDate(input.dueOn);
    const dueTime = checkTime(input.dueTime);
    if (dueTime && !dueOn) throw new TeamError("invalid", "Choose the day it's due as well as the time.");
    const reminders = [...new Set(input.reminders ?? [])].map(checkBefore);
    if (reminders.length > REMINDERS_MOST) throw tooManyReminders();
    const now = new Date();
    const parent = await checkParent(tx, s, null, input.parentId);
    if (parent?.isPrivate && input.isPrivate === false) throw new TeamError("invalid", "It's part of a task only you can see, so it's private too.");
    // What's made from something not everyone can see starts out private, as it says something about it.
    const isPrivate = input.isPrivate ?? (parent?.isPrivate || (!!input.from && (await core.mustSee(s, input.from, tx)).isPrivate === true));
    checkHolder(s, isPrivate, assigneeId);
    const [row] = await tx
      .insert(tasks)
      .values({
        id: newId("tsk"),
        workspaceId: s.workspaceId,
        number: await core.nextNumber(tx, s, "task"),
        title,
        body,
        status,
        priority: checkPriority(input.priority ?? 0),
        assigneeId,
        ...(await checkPlace(tx, s, input, { projectId: null, sectionId: null })),
        position: last(s.workspaceId),
        parentTaskId: parent?.id ?? null,
        isPrivate,
        dueOn,
        dueTime,
        dueTz: dueOn ? validZone(input.tz) : null,
        repeatRule,
        repeatAnchor: repeatRule && dueOn ? dueOn : null,
        createdBy: s.user.id,
        createdAt: now,
        updatedAt: now,
        finishedAt: isFinished(status) ? now : null,
      })
      .returning();
    const about = { kind: "task", id: row!.id };
    if (reminders.length) await tx.insert(taskReminders).values(reminders.map((b) => newReminder(row!, b, now)));
    await core.log(tx, s, about, "created");
    if (input.from) await core.linkSource(tx, s, about, input.from);
    // Only those just added, and that nobody has put anywhere yet.
    const added = (input.uploads ?? []).filter((f) => body.includes(f));
    if (added.length)
      await tx
        .update(files)
        .set({ taskId: row!.id, ...(isPrivate ? {} : { ownerId: null }) })
        .where(and(inArray(files.id, added), eq(files.workspaceId, s.workspaceId), eq(files.ownerId, s.user.id), eq(files.createdBy, s.user.id), isNull(files.folderId), isNull(files.taskId)));
    await core.recordText(tx, s, about, body);
    if (assigneeId) await core.notify(tx, s, assigneeId, "assigned", about, title);
    await core.emit(tx, s, "tasks", row!.id, taskAudience(row!));
    return row!;
  }

  const service = {
    async list(session: Session | null, query: TaskQuery = {}): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select()
        .where(
          and(
            visibleTasks(s),
            query.onlyOpen ? eq(tasks.isPrivate, false) : undefined,
            query.assignee === "none" ? isNull(tasks.assigneeId) : query.assignee ? eq(tasks.assigneeId, query.assignee === "me" ? s.user.id : query.assignee) : undefined,
            query.projectId === "none" ? isNull(tasks.projectId) : query.projectId ? eq(tasks.projectId, query.projectId) : undefined,
            query.status ? eq(tasks.status, query.status) : query.finished ? undefined : isNull(tasks.finishedAt),
            query.priority ? gte(tasks.priority, query.priority) : undefined,
            dueFilter(query),
            query.label ? exists(db.select({ x: sql`1` }).from(labelledTasks).where(and(eq(labelledTasks.taskId, tasks.id), eq(labelledTasks.labelId, query.label)))) : undefined,
            query.q?.trim() ? or(ilike(tasks.title, like(query.q)), ilike(tasks.body, like(query.q))) : undefined,
          ),
        )
        .orderBy(...order(query.sort))
        .limit(500);
      return listItems(s, rows);
    },

    /** Every one, by number. */
    async everything(session: Session | null): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      return listItems(s, await select().where(visibleTasks(s)).orderBy(asc(tasks.number)));
    },

    /** Unfinished tasks due in `[from, to)`, for the calendar. */
    async due(session: Session | null, from: string, to: string): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select().where(and(visibleTasks(s), isNull(tasks.finishedAt), gte(tasks.dueOn, from), lt(tasks.dueOn, to))).orderBy(asc(tasks.dueOn), desc(tasks.priority)).limit(500);
      return listItems(s, rows);
    },

    /** These tasks, finished or not, in no particular order. */
    async some(session: Session | null, ids: string[]): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      if (!ids.length) return [];
      return listItems(s, await select().where(and(visibleTasks(s), inArray(tasks.id, ids))));
    },

    /** A person's unfinished tasks due by `today`. One that's nobody's is on the list of whoever made it. */
    async dueFor(session: Session | null, today: string): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select().where(and(visibleTasks(s), isNull(tasks.finishedAt), lte(tasks.dueOn, today), sql`coalesce(${tasks.assigneeId}, ${tasks.createdBy}) = ${s.user.id}`)).orderBy(...order("due")).limit(500);
      return listItems(s, rows);
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [row] = await select().where(mine(s, id));
      if (!row) throw notFound();
      const about = { kind: "task", id };
      const [history, linked, childRows, parentRows, reminders, focus] = await Promise.all([
        comments.history(s, about),
        core.linked(s, about),
        select().where(and(visibleTasks(s), eq(tasks.parentTaskId, id))).orderBy(sql`${tasks.finishedAt} DESC NULLS FIRST`, asc(tasks.number)).limit(200),
        row.t.parentTaskId ? select().where(mine(s, row.t.parentTaskId)).limit(1) : Promise.resolve([]),
        db.select().from(taskReminders).where(and(eq(taskReminders.taskId, id), or(isNull(taskReminders.userId), eq(taskReminders.userId, s.user.id)))).orderBy(asc(taskReminders.before)),
        db.select().from(taskFocus).where(and(eq(taskFocus.taskId, id), eq(taskFocus.userId, s.user.id))).orderBy(desc(taskFocus.startedAt)).limit(200),
      ]);
      const [task] = await listItems(s, [row]);
      const [subtasks, parent] = await Promise.all([listItems(s, childRows), parentRows.length ? listItems(s, parentRows) : Promise.resolve([])]);
      return {
        task: task!,
        subtasks,
        parent: parent[0] ?? null,
        history,
        linked,
        /** The task's own reminders, and this person's "remind me later". */
        reminders: reminders.filter((r) => !r.userId),
        later: reminders.find((r) => r.userId)?.remindAt ?? null,
        /** This person's time on it, the latest first. */
        focus,
      };
    },

    async create(session: Session | null, input: TaskInput): Promise<TaskRow> {
      const s = core.allow(session, "editor");
      return db.transaction((tx) => make(tx, s, input));
    },

    /** Adds several subtasks to a task, in this order, or none of them. */
    async addSubtasks(session: Session | null, parentId: string, titles: string[]): Promise<TaskRow[]> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const made: TaskRow[] = [];
        for (const title of titles) made.push(await make(tx, s, { title, parentId }));
        return made;
      });
    },

    /**
     * Makes a task from something, such as a mail or a message, with its words in it and
     * a link both ways. From something not everyone can see, it's a private one.
     */
    async createFrom(session: Session | null, from: Pointer): Promise<TaskRow> {
      const s = core.allow(session, "editor");
      const source = await core.mustSee(s, from);
      const quote = (await core.read(s, from))?.quote;
      // Without its mentions: copying what someone wrote shouldn't notify people again.
      const words = quote && outsideText(quote.text).slice(0, 1500).trim();
      const title = outsideText(source.title).replace(/\s+/g, " ").trim().slice(0, LIMITS.title) || "Untitled";
      return service.create(s, { title, body: words ? `${quote.by}:\n\n${words.split(/\r?\n/).map((l) => `> ${l}`).join("\n")}` : "", from });
    },

    /** Changes only the fields given. */
    async update(session: Session | null, id: string, patch: Partial<Omit<TaskInput, "from" | "reminders" | "isPrivate" | "uploads">>, o: { today?: string | undefined } | string = {}): Promise<TaskRow> {
      const s = core.allow(session, "editor");
      const localToday = (typeof o === "string" ? o : o.today) ?? patch.today;
      return db.transaction((tx) => change(tx, s, id, patch, localToday));
    },

    async comment(session: Session | null, id: string, body: string, parentId?: string) {
      const s = core.allow(session, "viewer");
      const [row] = await db.select().from(tasks).where(mine(s, id));
      if (!row) throw notFound();
      return comments.add(s, { kind: "task", id }, body, [row.assigneeId, row.createdBy], "tasks", taskAudience(row), { parentId });
    },

    /** Deletes a task and its discussion. Whoever made it can, and admins. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        if (row.createdBy !== s.user.id) core.allow(s, "admin");
        await comments.removeAll(tx, { kind: "task", id });
        await core.forget(tx, "task", [id]);
        await tx.delete(tasks).where(eq(tasks.id, id));
        await core.emit(tx, s, "tasks", id, taskAudience(row));
      });
    },

    /**
     * Makes a task private, so only the person who made it sees it, or opens it to everyone. Only they can.
     * Making it private takes everything inside it along, with the files added there. Opening it does only with `inside`.
     */
    async setPrivate(session: Session | null, id: string, isPrivate: boolean, inside = isPrivate): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        if (row.createdBy !== s.user.id) throw new TeamError("invalid", "Only the person who made a task can change who sees it.");
        const all = [row];
        // Someone else's private subtasks are theirs to open, and aren't mentioned.
        if (isPrivate || inside)
          for (let level = [id]; level.length; ) {
            const next = await tx.select().from(tasks).where(and(visibleTasks(s), inArray(tasks.parentTaskId, level))).orderBy(asc(tasks.id)).for("update");
            all.push(...next);
            level = next.map((t) => t.id);
          }
        if (isPrivate) {
          if (row.assigneeId && row.assigneeId !== s.user.id) throw new TeamError("invalid", `${core.nameOf(s, row.assigneeId)} has this task, and couldn't see it any more. Take it off them first.`);
          if (all.some((t) => t.createdBy !== s.user.id || (t.assigneeId && t.assigneeId !== s.user.id))) throw new TeamError("invalid", "Someone else made or has one of its subtasks, and couldn't see it any more. Take those out first.");
        } else if (row.parentTaskId) {
          const [parent] = await tx.select({ isPrivate: tasks.isPrivate }).from(tasks).where(eq(tasks.id, row.parentTaskId)).for("share");
          if (parent?.isPrivate) throw new TeamError("invalid", "It's part of a task only you can see. Open that one first.");
        }
        const ids = all.filter((t) => t.isPrivate !== isPrivate).map((t) => t.id);
        if (!ids.length) return;
        await tx.update(tasks).set({ isPrivate }).where(inArray(tasks.id, ids));
        if (isPrivate) {
          // They couldn't see what theirs is part of any more, so it stands by itself.
          const theirs = await tx.update(tasks).set({ parentTaskId: null }).where(and(eq(tasks.workspaceId, s.workspaceId), inArray(tasks.parentTaskId, ids), ne(tasks.createdBy, s.user.id))).returning();
          for (const t of theirs) await core.emit(tx, s, "tasks", t.id, taskAudience(t));
        }
        for (const x of ids) await core.log(tx, s, { kind: "task", id: x }, "isPrivate", { to: isPrivate ? "yes" : null });
        // Files added in it go along, unless someone has since put them in a place of their own.
        if ((await tx.update(files).set({ ownerId: isPrivate ? s.user.id : null }).where(inArray(files.taskId, ids)).returning({ id: files.id })).length) await core.emit(tx, s, "files");
        // Everyone hears of it, as it comes or goes for them.
        for (const x of ids) await core.emit(tx, s, "tasks", x);
        await core.tellFavourites(tx, s, "task", ids);
      });
    },

    /** Puts a task just before another in the order people made, or last. With `patch`, somewhere else too, such as another section. */
    async place(session: Session | null, id: string, beforeId: string | null, patch?: Pick<TaskInput, "sectionId" | "projectId" | "assigneeId" | "priority" | "status">, o: { today?: string | undefined } = {}): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await holdOrder(tx, s);
        const all = await tx.select({ id: tasks.id, position: tasks.position }).from(tasks).where(eq(tasks.workspaceId, s.workspaceId)).orderBy(asc(tasks.position), asc(tasks.number));
        const [row] = await tx.select().from(tasks).where(mine(s, id));
        if (!row) throw notFound();
        for (const x of placeBefore(all, id, beforeId)) await tx.update(tasks).set({ position: x.position }).where(eq(tasks.id, x.id));
        // Both or neither. What's so already is left out: it may be something that couldn't be chosen now, such as someone who left.
        const rest = Object.fromEntries(Object.entries(patch ?? {}).filter(([k, v]) => v !== undefined && (v || null) !== (row[k as keyof TaskRow] || null)));
        if (Object.keys(rest).length) await change(tx, s, id, rest, o.today);
        await core.emit(tx, s, "tasks", id, taskAudience(row));
      });
    },

    /** The sections of a project, or of every project that isn't archived, in order. */
    async sections(session: Session | null, projectId?: string): Promise<(TaskSectionRow & { projectName: string })[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ x: taskSections, projectName: projects.name })
        .from(taskSections)
        .innerJoin(projects, eq(projects.id, taskSections.projectId))
        .where(and(eq(taskSections.workspaceId, s.workspaceId), projectId ? eq(taskSections.projectId, projectId) : isNull(projects.archivedAt)))
        .orderBy(asc(projects.name), asc(projects.id), asc(taskSections.position), asc(taskSections.id));
      return rows.map((r) => ({ ...r.x, projectName: r.projectName }));
    },
    async addSection(session: Session | null, projectId: string, name: string): Promise<TaskSectionRow> {
      const s = core.allow(session, "editor");
      const clean = required(name, "The section name", 80);
      return db.transaction(async (tx) => {
        await holdOrder(tx, s);
        await checkProject(tx, s, projectId || "none");
        const there = await tx.select({ position: taskSections.position }).from(taskSections).where(eq(taskSections.projectId, projectId));
        if (there.length >= 50) throw new TeamError("invalid", "A project can have 50 sections at most.");
        const [row] = await tx.insert(taskSections).values({ id: newId("sec"), workspaceId: s.workspaceId, projectId, name: clean, position: Math.max(0, ...there.map((x) => x.position)) + ORDER_STEP, createdBy: s.user.id }).returning();
        await core.emit(tx, s, "tasks");
        return row!;
      });
    },
    async renameSection(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      await mustFindSection(db, s, id);
      await db.update(taskSections).set({ name: required(name, "The section name", 80) }).where(eq(taskSections.id, id));
      await core.emit(db, s, "tasks");
    },
    /** Swaps a section with the one before or after it. */
    async moveSection(session: Session | null, id: string, by: -1 | 1): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await holdOrder(tx, s);
        const { projectId } = await mustFindSection(tx, s, id);
        const all = await tx.select({ id: taskSections.id, position: taskSections.position }).from(taskSections).where(eq(taskSections.projectId, projectId)).orderBy(asc(taskSections.position), asc(taskSections.id));
        const at = all.findIndex((x) => x.id === id);
        if (!all[at + by]) return;
        for (const x of placeBefore(all, id, (by < 0 ? all[at - 1] : all[at + 2])?.id ?? null)) await tx.update(taskSections).set({ position: x.position }).where(eq(taskSections.id, x.id));
        await core.emit(tx, s, "tasks");
      });
    },
    /** Its tasks stay in the project. */
    async removeSection(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await mustFindSection(db, s, id);
      await db.delete(taskSections).where(eq(taskSections.id, id));
      await core.emit(db, s, "tasks");
    },

    /** Every label, and how many unfinished tasks have it. */
    async labels(session: Session | null): Promise<(Label & { open: number })[]> {
      const s = core.allow(session, "viewer");
      return db
        .select({ id: taskLabels.id, name: taskLabels.name, open: count(tasks.id) })
        .from(taskLabels)
        .leftJoin(labelledTasks, eq(labelledTasks.labelId, taskLabels.id))
        .leftJoin(tasks, and(eq(tasks.id, labelledTasks.taskId), isNull(tasks.finishedAt), visibleTasks(s)))
        .where(eq(taskLabels.workspaceId, s.workspaceId))
        .groupBy(taskLabels.id)
        .orderBy(sql`lower(${taskLabels.name})`);
    },
    /** Puts a label on a task by its name, making the label if there's none. */
    async addLabel(session: Session | null, id: string, name: string): Promise<Label> {
      const s = core.allow(session, "editor");
      const clean = labelName(name);
      return db.transaction(async (tx) => {
        const [t] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!t) throw notFound();
        const named = and(eq(taskLabels.workspaceId, s.workspaceId), sql`lower(${taskLabels.name}) = lower(${clean})`);
        await tx.insert(taskLabels).values({ id: newId("lbl"), workspaceId: s.workspaceId, name: clean, createdBy: s.user.id }).onConflictDoNothing();
        const [label] = await tx.select().from(taskLabels).where(named).for("share");
        if (!label) throw new TeamError("conflict", "That label was just deleted. Try again.");
        const added = await tx.insert(labelledTasks).values({ taskId: id, labelId: label.id }).onConflictDoNothing().returning();
        if (added.length) {
          await core.log(tx, s, { kind: "task", id }, "label", { to: label.name });
          await core.emit(tx, s, "tasks", id, taskAudience(t));
        }
        return { id: label.id, name: label.name };
      });
    },
    async takeLabel(session: Session | null, id: string, labelId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [t] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!t) throw notFound();
        const [gone] = await tx.delete(labelledTasks).where(and(eq(labelledTasks.taskId, id), eq(labelledTasks.labelId, labelId))).returning();
        if (!gone) return;
        const [label] = await tx.select().from(taskLabels).where(eq(taskLabels.id, labelId));
        await core.log(tx, s, { kind: "task", id }, "label", { from: label!.name });
        await core.emit(tx, s, "tasks", id, taskAudience(t));
      });
    },
    async renameLabel(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const clean = labelName(name);
      const [other] = await db.select().from(taskLabels).where(and(eq(taskLabels.workspaceId, s.workspaceId), sql`lower(${taskLabels.name}) = lower(${clean})`));
      if (other && other.id !== id) throw new TeamError("conflict", "There's a label with that name already.");
      const rows = await db.update(taskLabels).set({ name: clean }).where(and(eq(taskLabels.id, id), eq(taskLabels.workspaceId, s.workspaceId))).returning();
      if (!rows.length) throw new TeamError("not_found", "That label doesn't exist any more.");
      await core.emit(db, s, "tasks");
    },
    /** Takes a label off everything. Whoever made it can, and admins. A saved view that asks for it shows nothing. */
    async removeLabel(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [row] = await db.select().from(taskLabels).where(and(eq(taskLabels.id, id), eq(taskLabels.workspaceId, s.workspaceId)));
      if (!row) throw new TeamError("not_found", "That label doesn't exist any more.");
      if (row.createdBy !== s.user.id) core.allow(s, "admin");
      await db.delete(taskLabels).where(eq(taskLabels.id, id));
      await core.emit(db, s, "tasks");
    },

    /** Reminds whoever has the task, this many minutes before it's due. Whoever made it, if nobody has it. */
    async addReminder(session: Session | null, id: string, before: number, tz?: string): Promise<TaskReminderRow> {
      const s = core.allow(session, "editor");
      checkBefore(before);
      return db.transaction(async (tx) => {
        const [t] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!t) throw notFound();
        const all = await tx.select().from(taskReminders).where(and(eq(taskReminders.taskId, id), isNull(taskReminders.userId)));
        const same = all.find((r) => r.before === before);
        if (same) return same;
        if (all.length >= REMINDERS_MOST) throw tooManyReminders();
        // A task from before zones were kept gets that of whoever first needs one.
        if (t.dueOn && !t.dueTz && tz) {
          t.dueTz = validZone(tz);
          await tx.update(tasks).set({ dueTz: t.dueTz }).where(eq(tasks.id, id));
          await moveReminders(tx, t);
        }
        const [row] = await tx.insert(taskReminders).values(newReminder(t, before, new Date())).returning();
        await core.emit(tx, s, "tasks", id, taskAudience(t));
        return row!;
      });
    },
    async removeReminder(session: Session | null, id: string, reminderId: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [t] = await db.select().from(tasks).where(mine(s, id));
      if (!t) throw notFound();
      await db.delete(taskReminders).where(and(eq(taskReminders.id, reminderId), eq(taskReminders.taskId, id), isNull(taskReminders.userId)));
      await core.emit(db, s, "tasks", id, taskAudience(t));
    },
    /** Reminds this person again at a time of their choosing, and puts away what's in their inbox now. Null takes that back. */
    async remindLater(session: Session | null, id: string, at: Date | null): Promise<void> {
      const s = core.allow(session, "viewer");
      if (at && sendAtError(at)) throw new TeamError("invalid", "Choose a time to be reminded that's still to come, within a year.");
      await db.transaction(async (tx) => {
        const [t] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!t) throw notFound();
        const own = and(eq(taskReminders.taskId, id), eq(taskReminders.userId, s.user.id));
        await tx.delete(taskReminders).where(own);
        if (at) {
          if (t.finishedAt) throw new TeamError("invalid", "This task is finished.");
          await tx.insert(taskReminders).values({ id: newId("rmd"), workspaceId: s.workspaceId, taskId: id, userId: s.user.id, remindAt: at });
          const put = await tx.update(notifications).set({ doneAt: new Date(), readAt: sql`coalesce(${notifications.readAt}, now())` }).where(and(eq(notifications.workspaceId, s.workspaceId), eq(notifications.userId, s.user.id), eq(notifications.type, "taskdue"), eq(notifications.entityId, id), isNull(notifications.doneAt))).returning({ id: notifications.id });
          if (put.length) await core.emit(tx, s, "inbox", undefined, [s.user.id]);
        }
        await core.emit(tx, s, "tasks", id, [s.user.id]);
      });
    },
    /** Worker: gives the reminders that are due, each once. What becomes of the row goes with the notification. Returns how many were told. */
    async remindDue(now = new Date()): Promise<number> {
      return db.transaction(async (tx) => {
        const due = await tx
          .select({ r: taskReminders, t: tasks })
          .from(taskReminders)
          .innerJoin(tasks, eq(tasks.id, taskReminders.taskId))
          .where(and(lte(taskReminders.remindAt, now), isNull(taskReminders.givenAt), isNull(tasks.finishedAt)))
          .orderBy(asc(taskReminders.remindAt))
          .limit(100)
          .for("update", { of: taskReminders, skipLocked: true });
        let told = 0;
        for (const { r, t } of due) {
          if (r.userId) await tx.delete(taskReminders).where(eq(taskReminders.id, r.id));
          else await tx.update(taskReminders).set({ givenAt: now }).where(eq(taskReminders.id, r.id));
          const who = r.userId ?? t.assigneeId ?? t.createdBy;
          if (await core.notify(tx, { workspaceId: r.workspaceId }, who, "taskdue", { kind: "task", id: t.id }, t.dueOn ? `Due ${t.dueOn}${t.dueTime ? ` at ${sayTime(t.dueTime, core.auth.clockOf(who))} (${t.dueTz})` : ""}` : "")) told++;
          await core.emit(tx, r, "tasks", t.id, taskAudience(t));
        }
        return told;
      });
    },

    /** Starts working on a task for a while. Whatever this person was working on before ends. */
    async startFocus(session: Session | null, id: string, minutes: number = FOCUS_DEFAULT): Promise<TaskFocusRow> {
      const s = core.allow(session, "viewer");
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > FOCUS_MOST) throw new TeamError("invalid", `Choose between 1 and ${FOCUS_MOST} minutes.`);
      return db.transaction(async (tx) => {
        const [t] = await tx.select({ id: tasks.id }).from(tasks).where(mine(s, id)).for("share");
        if (!t) throw notFound();
        // One at a time each, also when two pages start one at once.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`focus:${s.workspaceId}:${s.user.id}`}))`);
        const now = new Date();
        await endFocus(tx, s, now);
        const [row] = await tx.insert(taskFocus).values({ id: newId("foc"), workspaceId: s.workspaceId, taskId: id, userId: s.user.id, startedAt: now, minutes }).returning();
        await core.emit(tx, s, "tasks", id, [s.user.id]);
        return row!;
      });
    },
    /** Ends this person's session, now or when its time ran out. With `id`, only if it's that one: a page may not know another was started since. */
    async stopFocus(session: Session | null, id?: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const ended = await endFocus(db, s, new Date(), id);
      if (ended) await core.emit(db, s, "tasks", ended.taskId, [s.user.id]);
    },
    /** What this person is working on, or null. */
    async focusing(session: Session | null, now = new Date()): Promise<{ focus: TaskFocusRow; title: string } | null> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ focus: taskFocus, title: tasks.title }).from(taskFocus).innerJoin(tasks, and(eq(tasks.id, taskFocus.taskId), visibleTasks(s))).where(openFocus(s));
      return r && !focusEnd(r.focus, now) ? r : null;
    },

    async views(session: Session | null): Promise<TaskViewRow[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(taskViews).where(eq(taskViews.workspaceId, s.workspaceId)).orderBy(asc(taskViews.name), asc(taskViews.id));
      return rows.map((v) => ({ ...v, config: cleanTaskView(v.config) }));
    },

    /** Saves a view for everyone: a new one, or with `id` over one that's there. */
    async saveView(session: Session | null, input: { id?: string | undefined; name?: string | undefined; config: Parameters<typeof cleanTaskView>[0] }): Promise<TaskViewRow> {
      const s = core.allow(session, "editor");
      const config = cleanTaskView(input.config);
      const name = input.id && input.name === undefined ? undefined : required(input.name ?? "", "The name", 80);
      return db.transaction(async (tx) => {
        let row: TaskViewRow | undefined;
        if (input.id) [row] = await tx.update(taskViews).set({ config, ...(name ? { name } : {}) }).where(and(eq(taskViews.id, input.id), eq(taskViews.workspaceId, s.workspaceId))).returning();
        else {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`task-views:${s.workspaceId}`}))`);
          const [n] = await tx.select({ n: count() }).from(taskViews).where(eq(taskViews.workspaceId, s.workspaceId));
          if (n!.n >= 50) throw new TeamError("invalid", "There are 50 saved views already. Delete one first.");
          [row] = await tx.insert(taskViews).values({ id: newId("tvw"), workspaceId: s.workspaceId, name: name!, config, createdBy: s.user.id }).returning();
        }
        if (!row) throw new TeamError("not_found", "That view doesn't exist any more.");
        await core.emit(tx, s, "tasks");
        return row;
      });
    },

    /** Deletes a view, not the tasks in it. Whoever saved it can, and admins. */
    async removeView(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [row] = await db.select().from(taskViews).where(and(eq(taskViews.id, id), eq(taskViews.workspaceId, s.workspaceId)));
      if (!row) throw new TeamError("not_found", "That view doesn't exist any more.");
      if (row.createdBy !== s.user.id) core.allow(s, "admin");
      await db.delete(taskViews).where(eq(taskViews.id, id));
      await core.emit(db, s, "tasks");
    },

    /** `onlyOpen` leaves private tasks out of the counts. */
    async projects(session: Session | null, onlyOpen = false): Promise<(ProjectRow & { open: number })[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ p: projects, open: count(tasks.id) })
        .from(projects)
        .leftJoin(tasks, and(eq(tasks.projectId, projects.id), isNull(tasks.finishedAt), visibleTasks(s), onlyOpen ? eq(tasks.isPrivate, false) : undefined))
        .where(and(eq(projects.workspaceId, s.workspaceId), isNull(projects.archivedAt)))
        .groupBy(projects.id)
        .orderBy(asc(projects.name));
      return rows.map((r) => ({ ...r.p, open: r.open }));
    },

    async createProject(session: Session | null, name: string): Promise<ProjectRow> {
      const s = core.allow(session, "editor");
      const [row] = await db.insert(projects).values({ id: newId("prj"), workspaceId: s.workspaceId, name: required(name, "The project name", 80), createdBy: s.user.id }).returning();
      await core.emit(db, s, "tasks");
      return row!;
    },

    /** Hides a project. Its tasks keep their history and stay in "All". */
    async archiveProject(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.update(projects).set({ archivedAt: new Date() }).where(and(eq(projects.id, id), eq(projects.workspaceId, s.workspaceId)));
      await core.emit(db, s, "tasks");
    },
  };
  return service;
}
