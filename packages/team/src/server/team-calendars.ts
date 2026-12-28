/**
 * Team calendars: named groups of events, each with its own people and colour.
 *
 * Only the people in one see what's in it, wherever it turns up: in the calendar,
 * in search, behind a link or in the assistant. Not even an admin sees one they
 * aren't in. One can be for everyone in the workspace, including those who join later.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { and, eq, gt, inArray, isNull, or, sql, type SQL, type SQLWrapper } from "drizzle-orm";
import { isColour, type CalendarColour } from "../calendar";
import { required, TeamError, type Core, type Tx } from "./core";
import { events, files, teamCalendars, type TeamCalendarRow } from "./db/schema";

export interface TeamCalendarInput {
  name: string;
  colour: string;
  /** For everyone in the workspace. Then `members` isn't used. */
  everyone: boolean;
  members: string[];
}
export interface TeamCalendarView extends Pick<TeamCalendarRow, "id" | "name" | "colour" | "everyone" | "members" | "createdBy"> {
  /** Whether this person has its events in their calendar. */
  shown: boolean;
}

const isIn = (s: Session) => and(eq(teamCalendars.workspaceId, s.workspaceId), or(eq(teamCalendars.everyone, true), sql`${teamCalendars.members} @> ${JSON.stringify([s.user.id])}::jsonb`));

/** True for what's in no team calendar, or in one this person is in. */
export const openTo = (db: Database | Tx, s: Session, calendarId: SQLWrapper): SQL => or(sql`${calendarId} IS NULL`, sql`${calendarId} IN ${db.select({ id: teamCalendars.id }).from(teamCalendars).where(isIn(s))}`)!;

/** Who's in a team calendar, or undefined if that's everyone. */
export async function peopleIn(tx: Database | Tx, calendarId: string): Promise<string[] | undefined> {
  const [c] = await tx.select({ everyone: teamCalendars.everyone, members: teamCalendars.members }).from(teamCalendars).where(eq(teamCalendars.id, calendarId));
  return c?.everyone ? undefined : (c?.members ?? []);
}
/** Of these team calendars, those that aren't for everyone. */
export async function closedOnes(tx: Database | Tx, ids: (string | null)[]): Promise<Set<string>> {
  const some = [...new Set(ids.flatMap((id) => id ?? []))];
  return new Set(some.length ? (await tx.select({ id: teamCalendars.id }).from(teamCalendars).where(and(inArray(teamCalendars.id, some), eq(teamCalendars.everyone, false)))).map((c) => c.id) : []);
}
/** A team calendar this person is in, held so that nobody is taken out of it meanwhile. */
export async function holdTeamCalendar(tx: Tx, s: Session, id: string): Promise<TeamCalendarRow> {
  const [c] = await tx.select().from(teamCalendars).where(and(eq(teamCalendars.id, id), isIn(s))).for("share");
  if (!c) throw notFound();
  return c;
}
/** Leaves only people who are in the calendar among those who come to these events. */
export const keepOnly = async (tx: Tx, which: SQL | undefined, members: string[]): Promise<void> => {
  const kept = sql`(SELECT coalesce(jsonb_agg(a), '[]'::jsonb) FROM jsonb_array_elements(${events.attendees}) a WHERE ${JSON.stringify(members)}::jsonb @> a)`;
  await tx.update(events).set({ attendees: kept }).where(and(which, sql`NOT ${JSON.stringify(members)}::jsonb @> ${events.attendees}`));
};

const notFound = () => new TeamError("not_found", "That team calendar doesn't exist, or you aren't in it.");

export function createTeamCalendars(core: Core) {
  const { db } = core;
  const audience = (...all: Pick<TeamCalendarRow, "everyone" | "members">[]) => (all.some((c) => c.everyone) ? undefined : [...new Set(all.flatMap((c) => c.members))]);
  const hold = async (tx: Tx, s: Session, id: string) => {
    const [c] = await tx.select().from(teamCalendars).where(and(eq(teamCalendars.id, id), isIn(s))).for("update");
    if (!c) throw notFound();
    return c;
  };

  return {
    /** The team calendars this person is in. */
    async list(session: Session | null): Promise<TeamCalendarView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(teamCalendars).where(isIn(s)).orderBy(sql`lower(${teamCalendars.name})`);
      return rows.map(({ id, name, colour, everyone, members, createdBy, hiddenBy }) => ({ id, name, colour, everyone, members, createdBy, shown: !hiddenBy.includes(s.user.id) }));
    },

    /** Adds one, or changes one this person is in. Anyone taken out is no longer asked to its events. */
    async save(session: Session | null, id: string | null, input: TeamCalendarInput): Promise<string> {
      const s = core.allow(session, "editor");
      if (!isColour(input.colour)) throw new TeamError("invalid", "Choose one of the colours.");
      const members = [...new Set(input.members)];
      for (const m of members) core.mustBeMember(s, m);
      const set = { name: required(input.name, "The name", 60), colour: input.colour as CalendarColour, everyone: input.everyone, members: input.everyone ? [] : members };
      if (!set.everyone && !members.length) throw new TeamError("invalid", "Choose who's in it.");
      return db.transaction(async (tx) => {
        if (!id) {
          if (!set.everyone && !members.includes(s.user.id)) throw new TeamError("invalid", "You have to be in it yourself, or you couldn't see it.");
          const made = newId("tcl");
          await tx.insert(teamCalendars).values({ id: made, workspaceId: s.workspaceId, createdBy: s.user.id, ...set });
          await core.emit(tx, s, "events", undefined, audience(set));
          return made;
        }
        const was = await hold(tx, s, id);
        await tx.update(teamCalendars).set(set).where(eq(teamCalendars.id, id));
        if (!set.everyone) await keepOnly(tx, eq(events.teamCalendarId, id), members);
        await core.emit(tx, s, "events", undefined, audience(was, set));
        return id;
      });
    },

    /** Whether its events are in this person's own view of the calendar. Links and search still find them. */
    async setShown(session: Session | null, id: string, shown: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      const without = sql`${teamCalendars.hiddenBy} - ${s.user.id}::text`;
      const rows = await db.update(teamCalendars).set({ hiddenBy: shown ? without : sql`(${without}) || ${JSON.stringify([s.user.id])}::jsonb` }).where(and(eq(teamCalendars.id, id), isIn(s))).returning({ id: teamCalendars.id });
      if (!rows.length) throw notFound();
      await core.emit(db, s, "events", undefined, [s.user.id]);
    },

    /** Deletes one along with its past events. Those still to come have to be dealt with first, as their guests and people would need to know. */
    async remove(session: Session | null, id: string, now = new Date()): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const c = await hold(tx, s, id);
        if (c.createdBy !== s.user.id) core.allow(s, "admin");
        const all = await tx.select({ id: events.id, last: sql<Date>`coalesce(${events.seriesEndsAt}, ${events.endsAt})`.mapWith(events.endsAt) }).from(events).where(eq(events.teamCalendarId, id));
        const left = all.filter((e) => e.last > now).length;
        if (left) throw new TeamError("invalid", `${left === 1 ? "An event in it is" : `${left} events in it are`} still to come. Delete ${left === 1 ? "it" : "them"} or move ${left === 1 ? "it" : "them"} to another calendar first.`);
        await core.forget(tx, "event", all.map((e) => e.id));
        // Files added in its events go back to whoever added them, rather than to everyone.
        await tx.update(files).set({ ownerId: sql`${files.createdBy}`, teamCalendarId: null }).where(and(eq(files.teamCalendarId, id), isNull(files.ownerId)));
        await tx.delete(events).where(eq(events.teamCalendarId, id));
        await tx.delete(teamCalendars).where(eq(teamCalendars.id, id));
        await core.emit(tx, s, "events", undefined, audience(c));
      });
    },

    /** How many of its events are still to come, for the page to say. */
    async upcoming(session: Session | null, now = new Date()): Promise<Map<string, number>> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ id: events.teamCalendarId, n: sql<number>`count(*)::int` }).from(events).innerJoin(teamCalendars, eq(teamCalendars.id, events.teamCalendarId)).where(and(isIn(s), isNull(events.seriesId), gt(sql`coalesce(${events.seriesEndsAt}, ${events.endsAt})`, now))).groupBy(events.teamCalendarId);
      return new Map(rows.map((r) => [r.id!, r.n]));
    },
  };
}
