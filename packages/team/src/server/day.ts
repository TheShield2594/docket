/** Each person's own plan for the day. Nobody else sees it, and planning a task changes nothing about the task. */
import type { Session } from "@platform/auth";
import { and, desc, eq, gte, inArray, isNull, lt, max, or } from "drizzle-orm";
import { isEvening, leftOver, movesBlock, planFor, planKey, readKey, type Planned, type PlanKind, type PlanOrder } from "../day";
import { LIMITS, type EntityRef } from "../model";
import { mentionToken } from "../text/index";
import { addDays, dayOf, fromLocal, validZone } from "../time";
import { optional, TeamError, type Core, type Tx } from "./core";
import { dayNotes, dayPlans, events, tasks, type DayPlanRow } from "./db/schema";
import type { createEvents } from "./events";

export interface PlanItem extends Planned {
  about: EntityRef;
  done: boolean;
  /** The time kept for it, if it has any. */
  block: { id: string; startsAt: Date; endsAt: Date } | null;
}
export interface DayView {
  day: PlanItem[];
  evening: PlanItem[];
  /** Planned for an earlier day and not finished. */
  left: PlanItem[];
  note: string;
  /** Whether they've said the plan is made, and that the day is over. */
  planned: boolean;
  reviewed: boolean;
  /** What they wrote about the last day they wrote about, in the week before. */
  before: { day: string; note: string } | null;
}

const MOST = 200;

export function createDay(core: Core, eventsService: ReturnType<typeof createEvents>["service"]) {
  const { db } = core;
  const plansOf = (s: Session) => and(eq(dayPlans.workspaceId, s.workspaceId), eq(dayPlans.userId, s.user.id));
  const notesOf = (s: Session) => and(eq(dayNotes.workspaceId, s.workspaceId), eq(dayNotes.userId, s.user.id));
  const tell = (tx: Tx, s: Session) => core.emit(tx, s, "tasks", undefined, [s.user.id]);
  const target = [dayPlans.workspaceId, dayPlans.userId, dayPlans.kind, dayPlans.entityId];

  function checkDay(day: string): string {
    const d = new Date(`${day}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day) throw new TeamError("invalid", "That isn't a real day.");
    return day;
  }

  async function see(s: Session, rows: DayPlanRow[]): Promise<PlanItem[]> {
    const blockIds = rows.flatMap((r) => r.blockId ?? []);
    const [refs, blocks] = await Promise.all([core.resolve(s, rows.map((r) => ({ kind: r.kind, id: r.entityId }))), blockIds.length ? db.select({ id: events.id, startsAt: events.startsAt, endsAt: events.endsAt }).from(events).where(and(inArray(events.id, blockIds), eq(events.ownerId, s.user.id))) : []]);
    // What's gone, or was made private, drops out.
    return rows.flatMap((r) => {
      const about = refs.get(`${r.kind}:${r.entityId}`);
      return about ? [{ kind: r.kind, id: r.entityId, on: r.plannedOn, position: r.plannedOrder, evening: r.evening, about, done: !!about.done, block: blocks.find((b) => b.id === r.blockId) ?? null }] : [];
    });
  }

  async function nextPosition(tx: Tx, s: Session, day: string): Promise<number> {
    const [last] = await tx.select({ n: max(dayPlans.plannedOrder) }).from(dayPlans).where(and(plansOf(s), eq(dayPlans.plannedOn, day)));
    return (last?.n ?? -1) + 1;
  }

  async function put(tx: Tx, s: Session, list: { kind: PlanKind; id: string; evening?: boolean | undefined; blockId?: string | undefined }[], day: string): Promise<void> {
    let position = await nextPosition(tx, s, day);
    for (const { kind, id, evening, blockId } of list) {
      const set = { plannedOn: day, plannedOrder: position++, ...(evening === undefined ? {} : { evening }), ...(blockId ? { blockId } : {}) };
      await tx.insert(dayPlans).values({ workspaceId: s.workspaceId, userId: s.user.id, kind, entityId: id, ...set }).onConflictDoUpdate({ target, set });
    }
  }

  const mark = async (s: Session, day: string, set: Partial<typeof dayNotes.$inferInsert>) => {
    await db.transaction(async (tx) => {
      await tx.insert(dayNotes).values({ workspaceId: s.workspaceId, userId: s.user.id, day: checkDay(day), ...set }).onConflictDoUpdate({ target: [dayNotes.workspaceId, dayNotes.userId, dayNotes.day], set });
      await tell(tx, s);
    });
  };

  return {
    /** A day as this person planned it, and what's left over from before it. */
    async get(session: Session | null, day: string): Promise<DayView> {
      const s = core.allow(session, "viewer");
      checkDay(day);
      const unfinished = db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), isNull(tasks.finishedAt)));
      const [current, earlier, notes] = await Promise.all([
        db.select().from(dayPlans).where(and(plansOf(s), eq(dayPlans.plannedOn, day))).orderBy(dayPlans.plannedOrder).limit(1000),
        // Older ones than a month were let go of.
        db.select().from(dayPlans).where(and(plansOf(s), eq(dayPlans.kind, "task"), lt(dayPlans.plannedOn, day), gte(dayPlans.plannedOn, addDays(day, -31)), inArray(dayPlans.entityId, unfinished))).orderBy(desc(dayPlans.plannedOn)).limit(1000),
        db.select().from(dayNotes).where(and(notesOf(s), gte(dayNotes.day, addDays(day, -7)))),
      ]);
      const items = await see(s, [...current, ...earlier]);
      const own = notes.find((n) => n.day === day);
      const last = notes.filter((n) => n.day < day && n.body).sort((a, b) => b.day.localeCompare(a.day))[0];
      return { ...planFor(items, day), left: leftOver(items, day), note: own?.body ?? "", planned: !!own?.plannedAt, reviewed: !!own?.reviewedAt, before: last ? { day: last.day, note: last.body } : null };
    },

    /** Whether something is on the plan for a day. */
    async has(session: Session | null, p: { kind: string; id: string }, day: string): Promise<boolean> {
      const s = core.allow(session, "viewer");
      const [row] = await db.select({ on: dayPlans.plannedOn }).from(dayPlans).where(and(plansOf(s), eq(dayPlans.kind, p.kind as PlanKind), eq(dayPlans.entityId, p.id)));
      return row?.on === day;
    },

    /** Puts things at the end of a day's plan. One planned for another day moves. `blockId` is time kept for a task before it was taken off, to count for it again. */
    async plan(session: Session | null, list: { kind: PlanKind; id: string; evening?: boolean | undefined; blockId?: string | undefined }[], day: string): Promise<void> {
      const s = core.allow(session, "viewer");
      checkDay(day);
      if (list.length > MOST) throw new TeamError("invalid", `Plan ${MOST} things at a time at most.`);
      for (const p of list) {
        if (!readKey(planKey(p))) throw new TeamError("invalid", "Only tasks and events can be planned for a day.");
        await core.mustSee(s, p);
      }
      if (!list.length) return;
      const blockIds = list.flatMap((p) => (p.kind === "task" && p.blockId) || []);
      const kept = new Set((blockIds.length ? await db.select({ id: events.id }).from(events).where(and(inArray(events.id, blockIds), eq(events.workspaceId, s.workspaceId), eq(events.ownerId, s.user.id))) : []).map((e) => e.id));
      await db.transaction(async (tx) => {
        await put(tx, s, list.map((p) => ({ ...p, blockId: p.kind === "task" && kept.has(p.blockId ?? "") ? p.blockId : undefined })), day);
        await tell(tx, s);
      });
    },

    /** Takes things off the plan. The things themselves stay as they are, and so does any time kept for them. */
    async unplan(session: Session | null, list: { kind: PlanKind; id: string }[]): Promise<void> {
      const s = core.allow(session, "viewer");
      if (!list.length) return;
      await db.transaction(async (tx) => {
        await tx.delete(dayPlans).where(and(plansOf(s), or(...list.map((p) => and(eq(dayPlans.kind, p.kind), eq(dayPlans.entityId, p.id))))));
        await tell(tx, s);
      });
    },

    /** Puts a day's plan in this order. What isn't on that day's plan is passed over, and what isn't named goes last. */
    async arrange(session: Session | null, day: string, order: PlanOrder): Promise<void> {
      const s = core.allow(session, "viewer");
      checkDay(day);
      await db.transaction(async (tx) => {
        const rows = await tx.select().from(dayPlans).where(and(plansOf(s), eq(dayPlans.plannedOn, day))).orderBy(dayPlans.plannedOrder, dayPlans.kind, dayPlans.entityId).for("update");
        const wanted = new Map([...order.day.map((k) => [k, false] as const), ...order.evening.map((k) => [k, true] as const)]);
        const named = [...wanted.keys()];
        const place = (r: DayPlanRow) => {
          const i = named.indexOf(planKey({ kind: r.kind, id: r.entityId }));
          return i < 0 ? named.length : i;
        };
        const sorted = [...rows].sort((a, b) => place(a) - place(b));
        for (const [i, r] of sorted.entries()) {
          const evening = wanted.get(planKey({ kind: r.kind, id: r.entityId })) ?? r.evening;
          if (r.plannedOrder !== i || r.evening !== evening) await tx.update(dayPlans).set({ plannedOrder: i, evening }).where(and(plansOf(s), eq(dayPlans.kind, r.kind), eq(dayPlans.entityId, r.entityId)));
        }
        await tell(tx, s);
      });
    },

    /**
     * Keeps time for a task on this person's own calendar, as an event only they see, and plans the task
     * for that day. The time it already has moves, unless that was on a day gone by.
     */
    async block(session: Session | null, taskId: string, times: { startsAt: Date; endsAt: Date }, tz: string, now = new Date()): Promise<{ eventId: string; moved: boolean }> {
      const s = core.allow(session, "editor");
      const zone = validZone(tz);
      const about = await core.mustSee(s, { kind: "task", id: taskId });
      if (Number.isNaN(times.startsAt.getTime()) || Number.isNaN(times.endsAt.getTime())) throw new TeamError("invalid", "Choose when it starts and ends.");
      const [row] = await db.select().from(dayPlans).where(and(plansOf(s), eq(dayPlans.kind, "task"), eq(dayPlans.entityId, taskId)));
      const [had] = row?.blockId ? await db.select().from(events).where(and(eq(events.id, row.blockId), eq(events.ownerId, s.user.id))) : [];
      const moves = !!had && movesBlock(had, now, fromLocal(`${dayOf(now, zone)}T00:00`, zone));
      const eventId = moves
        ? (await eventsService.move(s, had.id, times)).id
        : (await eventsService.create(s, { title: about.title, body: mentionToken({ kind: "task", id: taskId, label: about.title }), ...times, tz: zone, isPrivate: true })).id;
      const day = dayOf(times.startsAt, zone);
      await db.transaction(async (tx) => {
        const evening = isEvening(times.startsAt, zone);
        // As it is by now: it may have been taken off meanwhile.
        const [held] = await tx.select({ on: dayPlans.plannedOn }).from(dayPlans).where(and(plansOf(s), eq(dayPlans.kind, "task"), eq(dayPlans.entityId, taskId))).for("update");
        if (held?.on !== day) await put(tx, s, [{ kind: "task", id: taskId, evening }], day);
        await tx.update(dayPlans).set({ blockId: eventId }).where(and(plansOf(s), eq(dayPlans.kind, "task"), eq(dayPlans.entityId, taskId)));
        await tell(tx, s);
      });
      return { eventId, moved: moves };
    },

    /** Says the day's plan is made, so it isn't asked for again. */
    planned: async (session: Session | null, day: string): Promise<void> => mark(core.allow(session, "viewer"), day, { plannedAt: new Date() }),
    /** Ends the day, with whatever its person wants to remember of it. */
    async review(session: Session | null, day: string, note: string): Promise<void> {
      await mark(core.allow(session, "viewer"), day, { body: optional(note, "The note", LIMITS.body), reviewedAt: new Date() });
    },
  };
}
