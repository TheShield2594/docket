import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { isFinished, LIMITS, TASK_STATUS_LABEL, TASK_STATUSES, type EntityRef, type TaskStatus } from "../model";
import { like, optional, required, TeamError, type Core, type Pointer, type Tx } from "./core";
import type { Comments } from "./comments";
import { projects, tasks, type ProjectRow, type TaskRow } from "./db/schema";

export interface TaskInput {
  title: string;
  body?: string | undefined;
  status?: string | undefined;
  priority?: number | undefined;
  assigneeId?: string | null | undefined;
  projectId?: string | null | undefined;
  /** `YYYY-MM-DD`. */
  dueOn?: string | null | undefined;
  /** What the task was made from, such as a mail thread. */
  from?: Pointer | undefined;
}

export interface TaskQuery {
  /** "me", "none" or a user ID. */
  assignee?: string | undefined;
  projectId?: string | undefined;
  /** Finished tasks are left out unless asked for. */
  finished?: boolean | undefined;
  q?: string | undefined;
}

export interface TaskListItem extends TaskRow {
  ref: string;
  assigneeName: string | null;
  projectName: string | null;
}

export const taskRef = (t: Pick<TaskRow, "number">): string => `T-${t.number}`;

function checkDate(value: string | null | undefined): string | null {
  if (!value) return null;
  const d = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) throw new TeamError("invalid", "That due date isn't a real date.");
  return value;
}
function checkStatus(value: string): TaskStatus {
  if (!(TASK_STATUSES as readonly string[]).includes(value)) throw new TeamError("invalid", `"${value}" isn't a task status.`);
  return value as TaskStatus;
}
function checkPriority(value: number): number {
  if (!Number.isInteger(value) || value < 0 || value > 3) throw new TeamError("invalid", "Choose a priority from the list.");
  return value;
}

export function createTasks(core: Core, comments: Comments) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That task doesn't exist, or it's in another workspace.");
  const mine = (s: Session, id: string) => and(eq(tasks.id, id), eq(tasks.workspaceId, s.workspaceId));
  const ref = (t: TaskRow): EntityRef => ({ kind: "task", id: t.id, title: t.title, detail: `${taskRef(t)} · ${TASK_STATUS_LABEL[t.status]}`, href: `/tasks/${t.id}`, done: isFinished(t.status) });

  core.register({
    kind: "task",
    resolve: async (tx, s, ids) => (await tx.select().from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), inArray(tasks.id, ids)))).map(ref),
    async search(s, q, limit) {
      const number = /^(?:t-?)?(\d{1,9})$/i.exec(q)?.[1];
      const match = or(ilike(tasks.title, like(q)), ilike(tasks.body, like(q)), number ? eq(tasks.number, Number(number)) : undefined);
      const rows = await db.select().from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), match)).orderBy(sql`${tasks.finishedAt} IS NOT NULL`, desc(tasks.updatedAt)).limit(limit);
      return rows.map(ref);
    },
  });

  async function checkProject(tx: Tx, s: Session, id: string | null | undefined): Promise<string | null> {
    if (!id) return null;
    const [p] = await tx.select({ id: projects.id }).from(projects).where(and(eq(projects.id, id), eq(projects.workspaceId, s.workspaceId), isNull(projects.archivedAt)));
    if (!p) throw new TeamError("invalid", "That project doesn't exist.");
    return id;
  }

  const listItem = (s: Session) => (r: { t: TaskRow; projectName: string | null }): TaskListItem => ({ ...r.t, ref: taskRef(r.t), assigneeName: core.nameOf(s, r.t.assigneeId), projectName: r.projectName });
  const select = () => db.select({ t: tasks, projectName: projects.name }).from(tasks).leftJoin(projects, eq(projects.id, tasks.projectId));

  return {
    async list(session: Session | null, query: TaskQuery = {}): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select()
        .where(
          and(
            eq(tasks.workspaceId, s.workspaceId),
            query.assignee === "none" ? isNull(tasks.assigneeId) : query.assignee ? eq(tasks.assigneeId, query.assignee === "me" ? s.user.id : query.assignee) : undefined,
            query.projectId ? eq(tasks.projectId, query.projectId) : undefined,
            query.finished ? undefined : isNull(tasks.finishedAt),
            query.q?.trim() ? or(ilike(tasks.title, like(query.q)), ilike(tasks.body, like(query.q))) : undefined,
          ),
        )
        .orderBy(sql`${tasks.finishedAt} DESC NULLS FIRST`, desc(tasks.priority), sql`${tasks.dueOn} ASC NULLS LAST`, asc(tasks.number))
        .limit(500);
      return rows.map(listItem(s));
    },

    /** Unfinished tasks due in `[from, to)`, for the calendar. */
    async due(session: Session | null, from: string, to: string): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select().where(and(eq(tasks.workspaceId, s.workspaceId), isNull(tasks.finishedAt), gte(tasks.dueOn, from), lt(tasks.dueOn, to))).orderBy(asc(tasks.dueOn), desc(tasks.priority)).limit(500);
      return rows.map(listItem(s));
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [row] = await select().where(mine(s, id));
      if (!row) throw notFound();
      const about = { kind: "task", id };
      const [history, linked] = await Promise.all([comments.history(s, about), core.linked(s, about)]);
      return { task: listItem(s)(row), history, linked };
    },

    async create(session: Session | null, input: TaskInput): Promise<TaskRow> {
      const s = core.allow(session, "editor");
      const title = required(input.title, "The title", LIMITS.title);
      const body = optional(input.body, "The description", LIMITS.body);
      const status = checkStatus(input.status || "todo");
      const assigneeId = core.mustBeMember(s, input.assigneeId || null);
      return db.transaction(async (tx) => {
        const now = new Date();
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
            projectId: await checkProject(tx, s, input.projectId),
            dueOn: checkDate(input.dueOn),
            createdBy: s.user.id,
            createdAt: now,
            updatedAt: now,
            finishedAt: isFinished(status) ? now : null,
          })
          .returning();
        const about = { kind: "task", id: row!.id };
        await core.log(tx, s, about, "created");
        if (input.from) await core.linkSource(tx, s, about, input.from);
        await core.recordText(tx, s, about, body);
        if (assigneeId) await core.notify(tx, s, assigneeId, "assigned", about, title);
        await core.emit(tx, s, "tasks", row!.id);
        return row!;
      });
    },

    /** Changes only the fields given. */
    async update(session: Session | null, id: string, patch: Partial<Omit<TaskInput, "from">>): Promise<TaskRow> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const [row] = await tx.select().from(tasks).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        const about = { kind: "task", id };
        const set: Partial<TaskRow> = {};
        if (patch.title !== undefined) set.title = required(patch.title, "The title", LIMITS.title);
        if (patch.body !== undefined) set.body = optional(patch.body, "The description", LIMITS.body);
        if (patch.status !== undefined) set.status = checkStatus(patch.status);
        if (patch.priority !== undefined) set.priority = checkPriority(patch.priority);
        if (patch.assigneeId !== undefined) set.assigneeId = core.mustBeMember(s, patch.assigneeId || null);
        // An unchanged project stays valid even after it's archived.
        if (patch.projectId !== undefined) set.projectId = (patch.projectId || null) === row.projectId ? row.projectId : await checkProject(tx, s, patch.projectId);
        if (patch.dueOn !== undefined) set.dueOn = checkDate(patch.dueOn);

        const changed = (Object.keys(set) as (keyof typeof set)[]).filter((k) => set[k] !== row[k]);
        if (!changed.length) return row;
        if (changed.includes("status")) set.finishedAt = isFinished(set.status!) ? (row.finishedAt ?? new Date()) : null;
        const [updated] = await tx.update(tasks).set({ ...set, updatedAt: new Date() }).where(eq(tasks.id, id)).returning();
        for (const k of changed) {
          const text = (v: unknown) => (v === null || v === undefined ? null : String(v));
          // Long text isn't copied into the history, only the fact that it changed.
          await core.log(tx, s, about, k, k === "body" ? {} : { from: text(row[k]), to: text(set[k]) });
        }
        if (changed.includes("body")) await core.recordText(tx, s, about, set.body!);
        if (changed.includes("assigneeId") && set.assigneeId) await core.notify(tx, s, set.assigneeId, "assigned", about, updated!.title);
        await core.emit(tx, s, "tasks", id);
        return updated!;
      });
    },

    async comment(session: Session | null, id: string, body: string) {
      const s = core.allow(session, "viewer");
      const [row] = await db.select().from(tasks).where(mine(s, id));
      if (!row) throw notFound();
      return comments.add(s, { kind: "task", id }, body, [row.assigneeId, row.createdBy], "tasks");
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
        await core.emit(tx, s, "tasks", id);
      });
    },

    async projects(session: Session | null): Promise<(ProjectRow & { open: number })[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ p: projects, open: count(tasks.id) })
        .from(projects)
        .leftJoin(tasks, and(eq(tasks.projectId, projects.id), isNull(tasks.finishedAt)))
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
}
