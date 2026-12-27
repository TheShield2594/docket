import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, lte, or, sql } from "drizzle-orm";
import { isFinished, LIMITS, TASK_STATUS_LABEL, TASK_STATUSES, type EntityRef, type TaskStatus } from "../model";
import { cleanTaskView, type TaskView } from "../tasks";
import { outsideText } from "../text/index";
import { like, optional, required, TeamError, type Core, type Pointer, type Tx } from "./core";
import type { Comments } from "./comments";
import { projects, tasks, taskViews, type ProjectRow, type TaskRow, type TaskViewRow } from "./db/schema";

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

/** Finished tasks are left out unless asked for, by `finished` or by their status. */
export interface TaskQuery extends Partial<Omit<TaskView, "layout" | "group">> {
  /** `YYYY-MM-DD` where the person is. Needed for `due`. */
  today?: string | undefined;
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
  const ref = (t: TaskRow): EntityRef => ({ kind: "task", id: t.id, title: t.title, detail: `${taskRef(t)} · ${TASK_STATUS_LABEL[t.status]}`, href: `/tasks/${t.id}`, done: isFinished(t.status), status: t.status });

  core.register({
    kind: "task",
    resolve: async (tx, s, ids) => (await tx.select().from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), inArray(tasks.id, ids)))).map(ref),
    async search(s, q, limit) {
      const number = /^(?:t-?)?(\d{1,9})$/i.exec(q)?.[1];
      const match = or(ilike(tasks.title, like(q)), ilike(tasks.body, like(q)), number ? eq(tasks.number, Number(number)) : undefined);
      const rows = await db.select().from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), match)).orderBy(sql`${tasks.finishedAt} IS NOT NULL`, desc(tasks.updatedAt)).limit(limit);
      return rows.map(ref);
    },
    owner: async () => null,
    async read(tx, s, id) {
      const [t] = await tx.select().from(tasks).where(mine(s, id));
      if (!t) return null;
      const said = await comments.history(s, { kind: "task", id });
      const facts = [`${taskRef(t)}: ${t.title}`, `Status: ${TASK_STATUS_LABEL[t.status]}`, `Assigned to: ${core.nameOf(s, t.assigneeId) ?? "nobody"}`, `Due: ${t.dueOn ?? "no date"}`];
      return { text: [...facts, "", outsideText(t.body), ...said.flatMap((h) => (h.type === "comment" ? [`${h.name}: ${outsideText(h.row.body)}`] : []))].join("\n").trim() };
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

  const day = (today: string, days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
  function dueFilter(q: TaskQuery) {
    if (q.due === "none") return isNull(tasks.dueOn);
    const today = q.today ?? new Date().toISOString().slice(0, 10);
    if (q.due === "late") return and(lt(tasks.dueOn, today), isNull(tasks.finishedAt));
    return q.due === "week" ? lte(tasks.dueOn, day(today, 7)) : undefined;
  }
  function order(sort: TaskQuery["sort"]) {
    const due = sql`${tasks.dueOn} ASC NULLS LAST`;
    const by = sort === "due" ? [due, desc(tasks.priority)] : sort === "updated" ? [desc(tasks.updatedAt)] : sort === "created" ? [desc(tasks.createdAt)] : sort === "title" ? [sql`lower(${tasks.title})`] : [desc(tasks.priority), due];
    // Finished ones stay at the end, latest first, whatever the order.
    return [sql`${tasks.finishedAt} DESC NULLS FIRST`, ...by, asc(tasks.number)];
  }

  const service = {
    async list(session: Session | null, query: TaskQuery = {}): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select()
        .where(
          and(
            eq(tasks.workspaceId, s.workspaceId),
            query.assignee === "none" ? isNull(tasks.assigneeId) : query.assignee ? eq(tasks.assigneeId, query.assignee === "me" ? s.user.id : query.assignee) : undefined,
            query.projectId === "none" ? isNull(tasks.projectId) : query.projectId ? eq(tasks.projectId, query.projectId) : undefined,
            query.status ? eq(tasks.status, query.status) : query.finished ? undefined : isNull(tasks.finishedAt),
            query.priority ? gte(tasks.priority, query.priority) : undefined,
            dueFilter(query),
            query.q?.trim() ? or(ilike(tasks.title, like(query.q)), ilike(tasks.body, like(query.q))) : undefined,
          ),
        )
        .orderBy(...order(query.sort))
        .limit(500);
      return rows.map(listItem(s));
    },

    /** Unfinished tasks due in `[from, to)`, for the calendar. */
    async due(session: Session | null, from: string, to: string): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select().where(and(eq(tasks.workspaceId, s.workspaceId), isNull(tasks.finishedAt), gte(tasks.dueOn, from), lt(tasks.dueOn, to))).orderBy(asc(tasks.dueOn), desc(tasks.priority)).limit(500);
      return rows.map(listItem(s));
    },

    /** A person's unfinished tasks due by `today`. One that's nobody's is on the list of whoever made it. */
    async dueFor(session: Session | null, today: string): Promise<TaskListItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await select().where(and(eq(tasks.workspaceId, s.workspaceId), isNull(tasks.finishedAt), lte(tasks.dueOn, today), sql`coalesce(${tasks.assigneeId}, ${tasks.createdBy}) = ${s.user.id}`)).orderBy(...order("due")).limit(500);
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

    /**
     * Makes a task from something, such as a mail or a message, with its words in it and
     * a link both ways. Everyone can see tasks, so `openly` says the person knows that
     * goes for what's copied out of something private too.
     */
    async createFrom(session: Session | null, from: Pointer, openly = false): Promise<TaskRow> {
      const s = core.allow(session, "editor");
      const source = await core.mustSee(s, from);
      if (source.isPrivate && !openly) throw new TeamError("invalid", "Everyone in the workspace can see tasks, but not everyone can see this.");
      const quote = (await core.read(s, from))?.quote;
      // Without its mentions: copying what someone wrote shouldn't notify people again.
      const words = quote && outsideText(quote.text).slice(0, 1500).trim();
      const title = outsideText(source.title).replace(/\s+/g, " ").trim().slice(0, LIMITS.title) || "Untitled";
      return service.create(s, { title, body: words ? `${quote.by}:\n\n${words.split(/\r?\n/).map((l) => `> ${l}`).join("\n")}` : "", from });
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
  return service;
}
