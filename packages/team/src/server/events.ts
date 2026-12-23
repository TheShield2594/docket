import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, desc, eq, gt, ilike, inArray, lt } from "drizzle-orm";
import { LIMITS, type EntityRef } from "../model";
import { like, optional, required, TeamError, type Core } from "./core";
import { events, type EventRow } from "./db/schema";

export interface EventInput {
  title: string;
  body?: string | undefined;
  location?: string | undefined;
  startsAt: Date;
  endsAt: Date;
  attendees?: string[] | undefined;
}

export function createEvents(core: Core) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That event doesn't exist, or it's in another workspace.");
  const mine = (s: Session, id: string) => and(eq(events.id, id), eq(events.workspaceId, s.workspaceId));
  const ref = (e: EventRow): EntityRef => ({ kind: "event", id: e.id, title: e.title, detail: `Event · ${e.startsAt.toISOString().slice(0, 10)}`, href: `/calendar/${e.id}` });

  core.register({
    kind: "event",
    resolve: async (tx, s, ids) => (await tx.select().from(events).where(and(eq(events.workspaceId, s.workspaceId), inArray(events.id, ids)))).map(ref),
    search: async (s, q, limit) => (await db.select().from(events).where(and(eq(events.workspaceId, s.workspaceId), ilike(events.title, like(q)))).orderBy(desc(events.startsAt)).limit(limit)).map(ref),
  });

  function clean(s: Session, input: EventInput) {
    const title = required(input.title, "The title", LIMITS.title);
    if (Number.isNaN(input.startsAt.getTime()) || Number.isNaN(input.endsAt.getTime())) throw new TeamError("invalid", "Choose when it starts and ends.");
    if (input.endsAt <= input.startsAt) throw new TeamError("invalid", "The event has to end after it starts.");
    const attendees = [...new Set(input.attendees ?? [])];
    for (const id of attendees) core.mustBeMember(s, id);
    return { title, body: optional(input.body, "The description", LIMITS.body), location: optional(input.location, "The place", LIMITS.title), startsAt: input.startsAt, endsAt: input.endsAt, attendees };
  }

  return {
    /** Events overlapping `[from, to)`. */
    async between(session: Session | null, from: Date, to: Date): Promise<EventRow[]> {
      const s = core.allow(session, "viewer");
      return db.select().from(events).where(and(eq(events.workspaceId, s.workspaceId), lt(events.startsAt, to), gt(events.endsAt, from))).orderBy(asc(events.startsAt)).limit(1000);
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [event] = await db.select().from(events).where(mine(s, id));
      if (!event) throw notFound();
      return { event, linked: await core.linked(s, { kind: "event", id }) };
    },

    async create(session: Session | null, input: EventInput): Promise<EventRow> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(events).values({ id: newId("evt"), workspaceId: s.workspaceId, createdBy: s.user.id, ...set }).returning();
        const about = { kind: "event", id: row!.id };
        const told = await core.recordText(tx, s, about, set.body);
        for (const id of set.attendees) if (!told.includes(id)) await core.notify(tx, s, id, "invited", about, set.title);
        await core.emit(tx, s, "events", row!.id);
        return row!;
      });
    },

    async update(session: Session | null, id: string, input: EventInput): Promise<void> {
      const s = core.allow(session, "editor");
      const set = clean(s, input);
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(events).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        await tx.update(events).set(set).where(eq(events.id, id));
        await core.recordText(tx, s, { kind: "event", id }, set.body);
        const moved = row.startsAt.getTime() !== set.startsAt.getTime() || row.endsAt.getTime() !== set.endsAt.getTime();
        for (const who of set.attendees) if (moved || !row.attendees.includes(who)) await core.notify(tx, s, who, "invited", { kind: "event", id }, moved ? `${set.title} (new time)` : set.title);
        await core.emit(tx, s, "events", id);
      });
    },

    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select().from(events).where(mine(s, id)).for("update");
        if (!row) throw notFound();
        if (row.createdBy !== s.user.id) core.allow(s, "admin");
        await core.forget(tx, "event", [id]);
        await tx.delete(events).where(eq(events.id, id));
        await core.emit(tx, s, "events", id);
      });
    },
  };
}
