/**
 * Keeps events in step with people's Google and Outlook calendars, both ways.
 *
 * An event is in at most one connected calendar. What that calendar said last is
 * kept with it, so a change is known to be ours or theirs field by field. If both
 * changed the same thing, theirs stands; a deletion on either side stands.
 * Everything that comes in is seen only by its owner until they share it.
 *
 * Each time of a repeating event arrives as an event of its own.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, eq, exists, gt, inArray, isNotNull, isNull, lt, lte, ne, notInArray, or, sql } from "drizzle-orm";
import { isColour, type Answer, type CalendarColour } from "../../calendar";
import { LIMITS } from "../../model";
import { outsideText } from "../../text/index";
import { DAY, validZone, wallClock } from "../../time";
import { TeamError, type Core, type Tx } from "../core";
import { bookings, calendarDeletions, calendars, eventAnswers, eventCopies, events, type CalendarRow, type EventFields, type EventRow, type SentEvent, type OAuthProviderId } from "../db/schema";
import { createOAuth, SignedOut, type OAuthOptions, type Tokens } from "../mail/oauth";
import type { SecretBox } from "../mail/secret";
import { MailProblem } from "../mail/transport";
import { parseAddresses } from "../mail/index";
import { calendarApi, CalendarProblem, type CalendarApi, type OtherCalendar, type RemoteItem, type SeriesChange } from "./api";

/** A connected calendar, without its tokens. */
export type CalendarView = Pick<CalendarRow, "id" | "provider" | "address" | "lastSyncAt" | "lastError" | "accountId" | "title" | "readOnly" | "colour" | "shown" | "busy" | "takesBookings"> & { name: string; signedOut: boolean };
interface Ticket {
  provider: OAuthProviderId;
  state: string;
  verifier: string;
  userId: string;
  workspaceId: string;
  expires: number;
  calendarId?: string | undefined;
}

const SIGN_IN_MS = 15 * 60_000;
const FRESH_MS = 5 * 60_000;
const EVERY_MS = 2 * 60_000;
const MAX_WAIT = 60 * 60_000;
/** Renewed with every page, so only a sync that died is taken over. */
const HOLD_MS = 5 * 60_000;
const BEHIND = 30 * DAY;
const AHEAD = 365 * DAY;
/** Everything is read again this often, so what's read keeps reaching a year ahead. */
const REFRESH = 7 * DAY;
export const PROVIDER_NAME: Record<OAuthProviderId, string> = { google: "Google", microsoft: "Microsoft" };

const TIME = ["startsAt", "endsAt", "allDay"] as const;
/** What another calendar should say about this event. */
const outside = (e: EventRow): EventFields => ({ title: e.title, body: outsideText(e.body).replace(/\r\n/g, "\n"), location: e.location, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString(), allDay: e.allDay });
/** Calendars tidy the spaces and line breaks in what they're sent. That isn't a change. */
const squash = (s: string) => s.replace(/\s+/g, " ").trim();
const sameTime = (a: EventFields, b: EventFields) => TIME.every((k) => a[k] === b[k]);

function difference(now: EventFields, before: EventFields): Partial<EventFields> {
  const out: Partial<EventFields> = {};
  for (const k of ["title", "body", "location"] as const) if (now[k] !== before[k]) out[k] = now[k];
  return sameTime(now, before) ? out : { ...out, startsAt: now.startsAt, endsAt: now.endsAt, allDay: now.allDay };
}

export function createCalendars(core: Core, { secrets, oauth: options }: { secrets: SecretBox; oauth?: OAuthOptions | undefined }) {
  const { db } = core;
  const oauth = createOAuth(options ?? { redirectUri: "", clients: {} }, "calendar");
  const mine = (s: Session) => and(eq(calendars.workspaceId, s.workspaceId), eq(calendars.ownerId, s.user.id));
  const notFound = () => new TeamError("not_found", "That calendar isn't connected.");
  const inCalendar = (c: CalendarRow) => eq(events.calendarId, c.id);
  const dirty = ne(events.rev, events.syncedRev);

  const sealed = (id: string, t: Tokens) => ({ ...(t.refreshToken ? { secret: secrets.seal(t.refreshToken, id) } : {}), accessSecret: secrets.seal(t.accessToken, `${id}/access`), accessExpiresAt: t.expiresAt });

  /** An access token, renewed when it's about to run out or `not` is the current one. Null once signed out. */
  async function accessToken(c: Pick<CalendarRow, "id" | "accountId">, not?: string): Promise<string | null> {
    // Every calendar in an account shares its sign-in.
    const id = c.accountId ?? c.id;
    // The row is held while renewing: two renewals at once could each cancel the other's token.
    return db.transaction(async (tx) => {
      const [c] = await tx.select().from(calendars).where(eq(calendars.id, id)).for("no key update");
      if (!c || c.signedOutAt) return null;
      if (c.accessSecret && c.accessExpiresAt && c.accessExpiresAt.getTime() - Date.now() > FRESH_MS) {
        const current = secrets.open(c.accessSecret, `${id}/access`);
        if (current !== not) return current;
      }
      try {
        const t = await oauth.refresh(c.provider, secrets.open(c.secret, id));
        await tx.update(calendars).set(sealed(id, t)).where(eq(calendars.id, id));
        return t.accessToken;
      } catch (e) {
        if (!(e instanceof SignedOut)) throw e;
        await tx
          .update(calendars)
          .set({ signedOutAt: new Date(), lastError: `${PROVIDER_NAME[c.provider]} no longer allows access to this calendar. Connect it again to carry on; the events already here stay.`, accessSecret: null, accessExpiresAt: null })
          .where(eq(calendars.id, id));
        return null;
      }
    });
  }

  /** Thrown to end a sync that can't go on because the calendar is signed out or gone. The reason is on the calendar. */
  class Stopped extends Error {}

  /** Still ours: when the hold runs out says whose it is, so a sync that lost it can't touch another's. */
  const ours = (c: CalendarRow) => and(eq(calendars.id, c.id), eq(calendars.heldUntil, c.heldUntil!));
  /** Holds the calendar for longer. Stops if another sync has taken over, or it's gone. */
  async function renew(c: CalendarRow): Promise<void> {
    if (c.heldUntil!.getTime() - Date.now() > HOLD_MS - 30_000) return;
    const heldUntil = new Date(Date.now() + HOLD_MS);
    const kept = await db.update(calendars).set({ heldUntil }).where(ours(c)).returning({ id: calendars.id });
    if (!kept.length) throw new Stopped();
    c.heldUntil = heldUntil;
  }

  /** Runs one request of a sync, with a new token if the one we have is refused. */
  async function ask<T>(c: CalendarRow, run: (token: string) => Promise<T>): Promise<T> {
    await renew(c);
    return withToken(c, run);
  }
  async function withToken<T>(c: Pick<CalendarRow, "id" | "accountId">, run: (token: string) => Promise<T>): Promise<T> {
    const first = await accessToken(c);
    if (!first) throw new Stopped();
    try {
      return await run(first);
    } catch (e) {
      if (!(e instanceof CalendarProblem) || e.kind !== "refused") throw e;
    }
    const second = await accessToken(c, first);
    if (!second) throw new Stopped();
    return run(second);
  }

  /**
   * For a change this sync makes: stops if the calendar is gone, or another sync has
   * taken over since, and keeps both from happening until the change is saved.
   */
  async function held(tx: Tx, c: CalendarRow): Promise<void> {
    const [still] = await tx.select({ id: calendars.id }).from(calendars).where(ours(c)).for("share");
    if (!still) throw new Stopped();
  }
  const guarded = <T>(c: CalendarRow, run: (tx: Tx) => Promise<T>): Promise<T> =>
    db.transaction(async (tx) => {
      await held(tx, c);
      return run(tx);
    });

  const emit = (tx: Tx, c: CalendarRow, e: EventRow) => core.emit(tx, c, "events", e.id, e.ownerId ? [e.ownerId] : undefined);

  async function drop(tx: Tx, c: CalendarRow, e: EventRow) {
    await core.forget(tx, "event", [e.id]);
    await tx.delete(events).where(eq(events.id, e.id));
    await emit(tx, c, e);
  }

  /**
   * Brings one event here up to date with its calendar. `sent` is what we just
   * told it, so its echo isn't taken for a change of theirs.
   */
  async function apply(c: CalendarRow, s: Session, item: RemoteItem, sent?: SentEvent): Promise<void> {
    await guarded(c, async (tx) => {
      const [e] = await tx.select().from(events).where(and(inCalendar(c), eq(events.externalId, item.id))).for("update");
      // A copy of something booked here. The booking is what counts, so only its going is noticed.
      const copy = and(eq(eventCopies.calendarId, c.id), eq(eventCopies.externalId, item.id));
      const [copied] = await tx.select({ id: eventCopies.eventId }).from(eventCopies).where(copy);
      if (copied) return void (item.event ? null : await tx.update(eventCopies).set({ gone: true }).where(copy));
      const theirs = item.event && { ...item.event, locked: item.event.locked || c.readOnly };
      if (!theirs) return void (e && (await drop(tx, c, e)));
      if (!e) {
        // Deleted here a moment ago, or outside the time we look at.
        const [deleted] = await tx.select().from(calendarDeletions).where(and(eq(calendarDeletions.calendarId, c.id), eq(calendarDeletions.externalId, item.id)));
        if (deleted || Date.parse(theirs.endsAt) < Date.now() - BEHIND || Date.parse(theirs.startsAt) > Date.now() + AHEAD) return;
        const id = newId("evt");
        const [made] = await tx
          .insert(events)
          .values({ id, workspaceId: c.workspaceId, title: theirs.title, body: theirs.body, location: theirs.location, startsAt: new Date(theirs.startsAt), endsAt: new Date(theirs.endsAt), allDay: theirs.allDay, attendees: [c.ownerId], ownerId: c.ownerId, calendarId: c.id, externalId: item.id, remote: theirs, uid: `${id.toLowerCase()}@docket`, createdBy: c.ownerId })
          .onConflictDoNothing()
          .returning();
        if (made) await emit(tx, c, made);
        return;
      }
      const here = outside(e);
      // Without an earlier answer, everything the same as ours is ours.
      const before: EventFields = { ...(e.remote ?? theirs), ...(sent?.fields ?? arrived(e.sending?.fields, theirs)) };
      const set: Partial<EventRow> = {};
      for (const k of ["title", "body", "location"] as const) if (theirs[k] !== before[k] && theirs[k] !== here[k] && !(sent && squash(theirs[k]) === squash(before[k]))) set[k] = theirs[k];
      const moved = !sameTime(theirs, before) && !sameTime(theirs, here);
      if (moved) Object.assign(set, { startsAt: new Date(theirs.startsAt), endsAt: new Date(theirs.endsAt), allDay: theirs.allDay, ...(theirs.allDay ? { tz: "UTC" } : {}) });
      const changed = Object.keys(set).length > 0;
      const after = outside({ ...e, ...set });
      const settled = Object.keys(difference(after, theirs)).length === 0;
      const syncedRev = settled ? e.rev : (sent?.rev ?? e.syncedRev);
      if (!changed && syncedRev === e.syncedRev && JSON.stringify(theirs) === JSON.stringify(e.remote)) return;
      const [now] = await tx
        .update(events)
        .set({ ...set, remote: theirs, syncedRev, sending: null, ...(settled || sent ? { syncError: null } : {}) })
        .where(eq(events.id, e.id))
        .returning();
      if (set.body !== undefined) await core.recordText(tx, s, { kind: "event", id: e.id }, set.body, undefined, true);
      // Colleagues said yes to another time.
      if (moved) await tx.delete(eventAnswers).where(eq(eventAnswers.eventId, e.id));
      if (moved) for (const who of now!.attendees) await core.notify(tx, s, who, "invited", { kind: "event", id: e.id }, `${now!.title} (new time)`);
      await emit(tx, c, now!);
    });
  }

  /** Of a change whose answer never came, what did get there. */
  function arrived(tried: Partial<EventFields> | undefined, theirs: EventFields): Partial<EventFields> {
    if (!tried) return {};
    const out: Partial<EventFields> = {};
    for (const k of ["title", "body", "location"] as const) if (tried[k] !== undefined && squash(tried[k]) === squash(theirs[k])) out[k] = theirs[k];
    return tried.startsAt !== undefined && sameTime({ ...theirs, ...tried }, theirs) ? { ...out, startsAt: theirs.startsAt, endsAt: theirs.endsAt, allDay: theirs.allDay } : out;
  }
  const trying = (c: CalendarRow, e: EventRow, sending: SentEvent) => guarded(c, (tx) => tx.update(events).set({ sending }).where(eq(events.id, e.id)));

  /** What couldn't be sent, and won't be until it's changed again: `rev` is what was tried. Anything else is tried again later. */
  async function giveUp(c: CalendarRow, e: EventRow, problem: unknown, rev = e.rev): Promise<void> {
    if (!(problem instanceof CalendarProblem) || !["denied", "invalid"].includes(problem.kind)) throw problem;
    await guarded(c, async (tx) => {
      await tx.update(events).set({ syncedRev: rev, sending: null, syncError: `${problem.message} It's different there.` }).where(eq(events.id, e.id));
      await emit(tx, c, e);
    });
  }

  /** Adds events made here. Returns what they're called there. */
  async function sendNew(c: CalendarRow, api: CalendarApi): Promise<string[]> {
    const made: string[] = [];
    for (const e of await db.select().from(events).where(and(inCalendar(c), isNull(events.remote), dirty)).orderBy(asc(events.createdAt)).limit(500)) {
      // Again exactly as before, if we didn't hear back: it may be there already. Anything newer follows as a change.
      const first: SentEvent = e.sending ?? { rev: e.rev, fields: outside(e) };
      try {
        if (!e.sending) await trying(c, e, first);
        const item = await ask(c, (t) => api.create(t, e.id, first.fields as EventFields));
        const still = await guarded(c, async (tx) => {
          const [here] = await tx.update(events).set({ externalId: item.id }).where(and(eq(events.id, e.id), inCalendar(c))).returning({ id: events.id });
          // Deleted here meanwhile.
          if (!here) await tx.insert(calendarDeletions).values({ eventId: e.id, calendarId: c.id, externalId: item.id }).onConflictDoUpdate({ target: calendarDeletions.eventId, set: { externalId: item.id } });
          return here;
        });
        if (still) {
          made.push(item.id);
          const s = who(c);
          if (s) await apply(c, s, item, first);
        }
      } catch (x) {
        await giveUp(c, e, x, first.rev);
      }
    }
    return made;
  }

  /**
   * Copies what's booked with this calendar's owner to it, and keeps the copies right. A copy
   * its owner deletes there stays deleted. Before reading, so a copy isn't taken for something new.
   */
  async function sendCopies(c: CalendarRow, api: CalendarApi): Promise<void> {
    const now = new Date();
    const had = new Map((await db.select().from(eventCopies).where(eq(eventCopies.calendarId, c.id))).map((x) => [x.eventId, x]));
    if (!c.takesBookings && !had.size) return;
    const booked = c.takesBookings
      ? (await db.select({ e: events }).from(bookings).innerJoin(events, eq(events.id, bookings.eventId)).where(and(eq(events.workspaceId, c.workspaceId), isNull(events.calendarId), isNull(events.rule), isNull(bookings.cancelledAt), gt(events.endsAt, now), sql`${events.attendees} @> ${JSON.stringify([c.ownerId])}::jsonb`)).orderBy(asc(events.startsAt))).map((x) => x.e)
      : [];
    const mineOnly = (eventId: string) => and(eq(eventCopies.eventId, eventId), eq(eventCopies.calendarId, c.id));
    // The same names every time, so connecting this calendar again finds the copy that's there.
    // Google doesn't let a name be used again once what had it is deleted, so then there's a next one.
    const names = (eventId: string) => Array.from({ length: 20 }, (_, i) => `copy ${eventId} ${c.ownerId}${i ? ` ${i}` : ""}`);
    const refused = (x: unknown) => x instanceof CalendarProblem && ["missing", "denied", "invalid"].includes(x.kind);
    for (const e of booked) {
      const copy = had.get(e.id);
      had.delete(e.id);
      const fields = outside(e);
      if (copy?.gone || (copy?.externalId && !Object.keys(difference(fields, copy.fields)).length)) continue;
      try {
        if (copy?.externalId) {
          await ask(c, (t) => api.update(t, copy.externalId!, difference(fields, copy.fields)));
          await guarded(c, (tx) => tx.update(eventCopies).set({ fields }).where(mineOnly(e.id)));
        } else {
          if (!copy) await guarded(c, (tx) => tx.insert(eventCopies).values({ eventId: e.id, calendarId: c.id, fields }));
          let item: RemoteItem | undefined;
          for (const name of names(e.id)) {
            item = await ask(c, (t) => api.create(t, name, copy?.fields ?? fields));
            if (item.event) break;
          }
          await guarded(c, (tx) => tx.update(eventCopies).set({ externalId: item!.id, gone: item!.event === null }).where(mineOnly(e.id)));
        }
      } catch (x) {
        if (!refused(x)) throw x;
        await guarded(c, (tx) => tx.update(eventCopies).set({ gone: true }).where(mineOnly(e.id)));
      }
    }
    // What's left was cancelled, isn't theirs any more, or is over. Copies of what's over stay there.
    for (const copy of had.values()) {
      const over = Date.parse(copy.fields.endsAt) <= now.getTime();
      if (over && Date.parse(copy.fields.endsAt) > now.getTime() - 2 * BEHIND) continue;
      // Still known as a copy while it may be there, or it would come back as an event of its own.
      if (!over && copy.gone && copy.externalId) continue;
      if (!over && !copy.gone) {
        let id = copy.externalId;
        try {
          for (const name of id ? [] : names(copy.eventId)) {
            const there = await ask(c, (t) => api.find(t, name));
            if (there?.event) id = there.id;
            if (id || !there) break;
          }
          if (id) await ask(c, (t) => api.remove(t, id!));
        } catch (x) {
          if (!refused(x)) throw x;
          if (id && (x as CalendarProblem).kind !== "missing") {
            await guarded(c, (tx) => tx.update(eventCopies).set({ externalId: id, gone: true }).where(mineOnly(copy.eventId)));
            continue;
          }
        }
      }
      await guarded(c, (tx) => tx.delete(eventCopies).where(mineOnly(copy.eventId)));
    }
  }

  async function sendDeletions(c: CalendarRow, api: CalendarApi): Promise<void> {
    for (const d of await db.select().from(calendarDeletions).where(eq(calendarDeletions.calendarId, c.id)).limit(500)) {
      try {
        const id = d.externalId ?? (await ask(c, (t) => api.find(t, d.eventId)))?.id;
        if (id) await ask(c, (t) => api.remove(t, id));
      } catch (e) {
        if (!(e instanceof CalendarProblem) || !["missing", "denied", "invalid"].includes(e.kind)) throw e;
        // It won't be deleted there, so bring it back rather than leave the two different.
        if (e.kind !== "missing") await db.update(calendars).set({ cursor: null }).where(ours(c));
      }
      await guarded(c, (tx) => tx.delete(calendarDeletions).where(eq(calendarDeletions.eventId, d.eventId)));
    }
  }

  async function sendChange(c: CalendarRow, s: Session, api: CalendarApi, e: EventRow, again = true): Promise<void> {
    if (again && !e.remote!.etag) {
      // Outlook can't be asked to refuse our change if the event changed there meanwhile, so look right before sending.
      await apply(c, s, await ask(c, (t) => api.get(t, e.externalId!)));
      const [now] = await db.select().from(events).where(and(eq(events.id, e.id), inCalendar(c), dirty));
      return now && (await sendChange(c, s, api, now, false));
    }
    const fields = difference(outside(e), e.remote!);
    if (e.remote!.keepBody) delete fields.body;
    if (!Object.keys(fields).length) return void (await guarded(c, (tx) => tx.update(events).set({ syncedRev: e.rev, sending: null, syncError: null }).where(eq(events.id, e.id))));
    const sent = { rev: e.rev, fields };
    await trying(c, e, sent);
    try {
      await apply(c, s, await ask(c, (t) => api.update(t, e.externalId!, fields, e.remote!.etag)), sent);
    } catch (x) {
      if (!(x instanceof CalendarProblem) || x.kind !== "changed") throw x;
      // Changed there since we read it, and ours was refused, so nothing there is ours.
      await guarded(c, (tx) => tx.update(events).set({ sending: null }).where(eq(events.id, e.id)));
      if (!again) throw x;
      // Take that in first, so theirs wins, then send what's left.
      await apply(c, s, await ask(c, (t) => api.get(t, e.externalId!)));
      const [now] = await db.select().from(events).where(and(eq(events.id, e.id), inCalendar(c), dirty));
      if (now) await sendChange(c, s, api, now, false);
    }
  }

  async function sendChanges(c: CalendarRow, s: Session, api: CalendarApi): Promise<void> {
    for (const e of await db.select().from(events).where(and(inCalendar(c), isNotNull(events.remote), dirty)).limit(500)) {
      try {
        await sendChange(c, s, api, e);
      } catch (x) {
        if (x instanceof CalendarProblem && x.kind === "missing") await apply(c, s, { id: e.externalId!, event: null });
        else await giveUp(c, e, x);
      }
    }
  }

  async function receive(c: CalendarRow, s: Session, api: CalendarApi, made: string[]): Promise<void> {
    const [now] = await db.select().from(calendars).where(eq(calendars.id, c.id));
    if (!now) throw new Stopped();
    const window = { from: new Date(Date.now() - BEHIND), to: new Date(Date.now() + AHEAD) };
    const read = async (cursor: string | null) => {
      const seen = new Set(made);
      const next = await ask(c, (t) =>
        api.changes(t, cursor, window, async (items) => {
          await renew(c);
          for (const i of items) {
            seen.add(i.id);
            await apply(c, s, i);
          }
        }),
      );
      if (!cursor) {
        // Everything there was listed, so what wasn't has gone.
        const gone = await db
          .select({ id: events.externalId })
          .from(events)
          .where(and(inCalendar(c), isNotNull(events.remote), lt(events.startsAt, window.to), gt(events.endsAt, window.from), seen.size ? notInArray(events.externalId, [...seen]) : undefined));
        for (const { id } of gone) await apply(c, s, { id: id!, event: null });
      }
      await db.update(calendars).set({ cursor: next, ...(cursor ? {} : { windowEnd: window.to }) }).where(ours(c));
    };
    const stale = !now.cursor || !now.windowEnd || now.windowEnd.getTime() < window.to.getTime() - REFRESH;
    if (stale) return read(null);
    try {
      await read(now.cursor);
    } catch (e) {
      if (!(e instanceof CalendarProblem) || e.kind !== "expired") throw e;
      await read(null);
    }
  }

  /** Its time has come, or something changed here. After a failure, changes wait for the next try too. */
  const due = (now: Date) =>
    or(
      isNull(calendars.nextSyncAt),
      lte(calendars.nextSyncAt, now),
      and(eq(calendars.failures, 0), or(exists(db.select({ x: sql`1` }).from(events).where(and(eq(events.calendarId, calendars.id), dirty))), exists(db.select({ x: sql`1` }).from(calendarDeletions).where(eq(calendarDeletions.calendarId, calendars.id))))),
    );

  /** The calendar's owner, if they're still in the workspace. */
  function who(c: CalendarRow): Session | null {
    const m = core.auth.listWorkspaceMembers(c.workspaceId).find((x) => x.user.id === c.ownerId);
    return m ? { user: m.user, workspaceId: c.workspaceId } : null;
  }

  const apiOf = (c: Pick<CalendarRow, "provider" | "remoteId">) => calendarApi(c.provider, options?.fetch, c.remoteId);

  /** Runs one request someone is waiting for, and puts what goes wrong in words for them. */
  async function direct<T>(c: CalendarRow, run: (api: CalendarApi, token: string) => Promise<T>): Promise<T> {
    const name = PROVIDER_NAME[c.provider];
    try {
      return await withToken(c, (t) => run(apiOf(c), t));
    } catch (e) {
      if (e instanceof Stopped) throw new TeamError("invalid", `${name} no longer allows access to this calendar. Connect it again first.`);
      if (e instanceof MailProblem) throw new TeamError("invalid", e.message);
      if (e instanceof CalendarProblem) throw new TeamError("invalid", e.kind === "away" ? `Couldn't reach ${name}. Try again in a moment.` : e.kind === "changed" ? `This changed at ${name} meanwhile. Try again.` : e.message);
      throw e;
    }
  }
  /** One of this person's own events, with the connected calendar it's in. */
  async function theirEvent(s: Session, id: string): Promise<{ c: CalendarRow; e: EventRow & { externalId: string } }> {
    const [row] = await db.select({ c: calendars, e: events }).from(events).innerJoin(calendars, eq(calendars.id, events.calendarId)).where(and(eq(events.id, id), mine(s)));
    if (!row) throw new TeamError("not_found", "That event isn't in one of your connected calendars.");
    if (!row.e.externalId || !row.e.remote) throw new TeamError("invalid", `This event hasn't reached ${PROVIDER_NAME[row.c.provider]} yet. Try again in a moment.`);
    return { c: row.c, e: { ...row.e, externalId: row.e.externalId } };
  }

  async function sync(id: string, now = false): Promise<void> {
    const time = new Date();
    const [c] = await db
      .update(calendars)
      .set({ heldUntil: new Date(Date.now() + HOLD_MS) })
      .where(and(eq(calendars.id, id), isNull(calendars.signedOutAt), or(isNull(calendars.heldUntil), lte(calendars.heldUntil, time)), now ? undefined : due(time)))
      .returning();
    if (!c) return;
    let problem: string | null = null;
    let wait = 0;
    let stopped = false;
    try {
      const s = who(c);
      if (s) {
        const api = apiOf(c);
        // Before reading, so what we add isn't taken for something new.
        const made = await sendNew(c, api);
        await sendCopies(c, api);
        await sendDeletions(c, api);
        // Before sending changes, so theirs win.
        await receive(c, s, api, made);
        await sendChanges(c, s, api);
      }
    } catch (e) {
      if (e instanceof Stopped) stopped = true;
      else {
        const known = e instanceof CalendarProblem || e instanceof MailProblem;
        problem = known ? e.message : "Something went wrong while syncing this calendar. It will be tried again.";
        if (e instanceof CalendarProblem && e.kind === "refused") problem = `${PROVIDER_NAME[c.provider]} accepted the sign-in, but not for this calendar. Connect it again, and allow access to your calendar.`;
        if (e instanceof CalendarProblem) wait = e.waitMs;
        if (!known) console.error(`Calendar sync failed for ${c.id}:`, e);
      }
    }
    const failures = problem ? c.failures + 1 : 0;
    const later = Date.now() + (problem ? Math.max(wait, Math.min(60_000 * 2 ** (failures - 1), MAX_WAIT)) : EVERY_MS);
    await db
      .update(calendars)
      .set({ heldUntil: null, failures, nextSyncAt: new Date(later), ...(stopped ? {} : { lastError: problem }), ...(problem || stopped ? {} : { lastSyncAt: new Date() }) })
      .where(ours(c));
  }

  return {
    /** Providers whoever runs the server has set up for calendars. */
    providers: () => oauth.list(),

    /** This person's own connected calendars. Nobody sees anyone else's. */
    async list(session: Session | null): Promise<CalendarView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select().from(calendars).where(mine(s)).orderBy(asc(calendars.createdAt));
      return rows.map((c) => ({ id: c.id, provider: c.provider, name: PROVIDER_NAME[c.provider], address: c.address, lastSyncAt: c.lastSyncAt, lastError: c.lastError, signedOut: rows.some((r) => r.id === (c.accountId ?? c.id) && r.signedOutAt !== null), accountId: c.accountId, title: c.title, readOnly: c.readOnly, colour: c.colour, shown: c.shown, busy: c.busy, takesBookings: c.takesBookings }));
    },

    /** The other calendars in a connected account that aren't here yet. */
    async others(session: Session | null, id: string): Promise<OtherCalendar[]> {
      const s = core.allow(session, "editor");
      const [c] = await db.select().from(calendars).where(and(eq(calendars.id, id), mine(s), isNull(calendars.accountId)));
      if (!c) throw notFound();
      const here = new Set((await db.select({ id: calendars.remoteId }).from(calendars).where(eq(calendars.accountId, id))).map((x) => x.id));
      const all = await direct(c, (api, t) =>
        api.others(t).catch((e: unknown) => {
          // Signed in before this was asked for, or it was left unticked.
          if (e instanceof CalendarProblem && e.kind === "denied") throw new TeamError("invalid", `${PROVIDER_NAME[c.provider]} hasn't been asked to show your other calendars. Use “Connect again”, and accept everything it asks for.`);
          throw e;
        }),
      );
      return all.filter((o) => !here.has(o.id));
    },

    /** Brings in another calendar from a connected account. */
    async add(session: Session | null, id: string, remoteId: string): Promise<string> {
      const s = core.allow(session, "editor");
      const found = (await this.others(s, id)).find((o) => o.id === remoteId);
      if (!found) throw new TeamError("invalid", "That calendar isn't in this account, or it's here already.");
      const [main] = await db.select().from(calendars).where(and(eq(calendars.id, id), mine(s)));
      if (!main) throw notFound();
      const made = newId("cal");
      // Birthdays, holidays and other people's calendars don't take this person's time unless they say so.
      const rows = await db.insert(calendars).values({ id: made, workspaceId: s.workspaceId, ownerId: s.user.id, provider: main.provider, address: main.address, accountId: id, remoteId, title: found.title, readOnly: found.readOnly, busy: !found.readOnly, secret: "" }).onConflictDoNothing().returning({ id: calendars.id });
      if (!rows.length) throw new TeamError("conflict", "That calendar is here already.");
      return made;
    },

    /** How this person sees one of their calendars, and whether it takes their time. */
    async setUp(session: Session | null, id: string, input: { colour: string; shown: boolean; busy: boolean; takesBookings: boolean }): Promise<void> {
      const s = core.allow(session, "viewer");
      if (!isColour(input.colour)) throw new TeamError("invalid", "Choose one of the colours.");
      const colour: CalendarColour = input.colour;
      await db.transaction(async (tx) => {
        // All of theirs, so choosing two at once can't leave both chosen.
        const c = (await tx.select().from(calendars).where(mine(s)).orderBy(asc(calendars.id)).for("update")).find((x) => x.id === id);
        if (!c) throw notFound();
        if (input.takesBookings && c.readOnly) throw new TeamError("invalid", "Bookings can't be copied to a calendar you can't change.");
        // One is enough: the same booking twice would look like two.
        if (input.takesBookings) await tx.update(calendars).set({ takesBookings: false, nextSyncAt: null }).where(and(mine(s), eq(calendars.takesBookings, true), ne(calendars.id, id)));
        await tx.update(calendars).set({ colour, shown: input.shown, busy: input.busy, takesBookings: input.takesBookings, ...(input.takesBookings === c.takesBookings ? {} : { nextSyncAt: null }) }).where(eq(calendars.id, id));
        await core.emit(tx, s, "events", undefined, [s.user.id]);
      });
    },

    /** Answers someone else's invitation, at the provider, which tells them. */
    async answer(session: Session | null, eventId: string, status: Answer): Promise<void> {
      const s = core.allow(session, "viewer");
      const { c, e } = await theirEvent(s, eventId);
      if (!e.remote!.answer) throw new TeamError("invalid", "Nobody else invited you to this event, so there's nothing to answer.");
      await direct(c, (api, t) => api.answer(t, e.externalId, status));
      // Shown right away. Reading the calendar again puts it right if it's not so.
      await db.update(events).set({ remote: { ...e.remote!, answer: status, free: status === "declined" } }).where(eq(events.id, e.id));
      await sync(c.id, true);
    },

    /** Says who's invited to an event in a connected calendar. The provider sends the invitations. */
    async invite(session: Session | null, eventId: string, guests: string): Promise<void> {
      const s = core.allow(session, "editor");
      const { c, e } = await theirEvent(s, eventId);
      if (e.remote!.locked) throw new TeamError("invalid", "Only whoever made this event can invite people to it.");
      const wanted = [...new Set(guests.trim() ? parseAddresses(guests.replace(/[\r\n]+/g, ","), "The guests").map((a) => a.address) : [])].filter((a) => a !== c.address);
      if (wanted.length > 100) throw new TeamError("invalid", "Invite 100 guests at most.");
      await direct(c, (api, t) => api.invite(t, e.externalId, wanted));
      await sync(c.id, true);
    },

    /** Changes every time of an event that repeats in a connected calendar. `startsAt` and `endsAt` are the new ones of the time it's asked from. */
    async changeSeries(session: Session | null, eventId: string, input: { title: string; body: string; location: string; startsAt: Date; endsAt: Date; tz: string }): Promise<void> {
      const s = core.allow(session, "editor");
      const { c, e } = await theirEvent(s, eventId);
      if (!e.remote!.series) throw new TeamError("invalid", "This event doesn't repeat.");
      if (e.remote!.locked) throw new TeamError("invalid", "This event can only be changed in the calendar it came from.");
      if (!input.title.trim() || input.title.length > LIMITS.title || input.location.length > LIMITS.title || input.body.length > LIMITS.body) throw new TeamError("invalid", "Give the event a title, and keep it and the details shorter.");
      if (!(input.endsAt > input.startsAt)) throw new TeamError("invalid", "The event has to end after it starts.");
      const zone = e.allDay ? "UTC" : validZone(input.tz);
      const by = (a: Date, b: Date) => wallClock(a.getTime(), zone) - wallClock(b.getTime(), zone);
      const [start, end] = [by(input.startsAt, e.startsAt), by(input.endsAt, e.endsAt)];
      const day = (d: Date) => Math.floor(wallClock(d.getTime(), zone) / DAY);
      if (day(input.startsAt) !== day(e.startsAt) || (e.allDay && end)) throw new TeamError("invalid", `Every time can be moved to another hour from here, but not to another day. Do that in ${PROVIDER_NAME[c.provider]}.`);
      const text = outside({ ...e, title: input.title.trim(), body: input.body.trim(), location: input.location.trim() });
      const before = outside(e);
      if (e.remote!.keepBody && squash(text.body) !== squash(before.body)) throw new TeamError("invalid", "The details of this event can only be changed in the calendar it came from. The rest can be changed here.");
      const change: SeriesChange = { ...(text.title === before.title ? {} : { title: text.title }), ...(text.body === before.body ? {} : { body: text.body }), ...(text.location === before.location ? {} : { location: text.location }), ...(start ? { start } : {}), ...(end ? { end } : {}) };
      if (!Object.keys(change).length) return;
      await direct(c, (api, t) => api.changeSeries(t, e.remote!.series!, change));
      await sync(c.id, true);
    },

    /** Deletes every time of an event that repeats in a connected calendar. */
    async removeSeries(session: Session | null, eventId: string): Promise<void> {
      const s = core.allow(session, "editor");
      const { c, e } = await theirEvent(s, eventId);
      if (!e.remote!.series) throw new TeamError("invalid", "This event doesn't repeat.");
      if (e.remote!.locked) throw new TeamError("invalid", "This event can only be deleted in the calendar it came from.");
      await direct(c, (api, t) => api.remove(t, e.remote!.series!));
      await sync(c.id, true);
    },

    /** Starts connecting a calendar at its provider. Send the person to `url`, keep `ticket` in their browser, and give it back to `finishSignIn`. */
    async startSignIn(session: Session | null, input: { provider: string } | { calendarId: string }): Promise<{ url: string; ticket: string }> {
      const s = core.allow(session, "editor");
      let known: Pick<Ticket, "provider" | "calendarId">;
      let hint: string | undefined;
      if ("calendarId" in input) {
        const [c] = await db.select().from(calendars).where(and(eq(calendars.id, input.calendarId), mine(s), isNull(calendars.accountId)));
        if (!c) throw notFound();
        known = { provider: c.provider, calendarId: c.id };
        hint = c.address;
      } else known = { provider: input.provider as OAuthProviderId };
      if (!oauth.list().some((p) => p.id === known.provider)) throw new TeamError("invalid", "Connecting that kind of calendar isn't set up on this server.");
      const { url, state, verifier } = oauth.start(known.provider, hint);
      const ticket: Ticket = { ...known, state, verifier, userId: s.user.id, workspaceId: s.workspaceId, expires: Date.now() + SIGN_IN_MS };
      return { url, ticket: secrets.seal(JSON.stringify(ticket), "calendar-sign-in") };
    },

    async finishSignIn(session: Session | null, sealedTicket: string | undefined, back: { state?: string | null; code?: string | null; error?: string | null }): Promise<string> {
      const s = core.allow(session, "editor");
      const again = () => new TeamError("invalid", "That sign-in wasn't started here, or it took too long. Start again.");
      let t: Ticket;
      try {
        t = JSON.parse(secrets.open(sealedTicket ?? "", "calendar-sign-in")) as Ticket;
      } catch {
        throw again();
      }
      if (t.userId !== s.user.id || t.workspaceId !== s.workspaceId || t.expires < Date.now() || !back.state || !oauth.sameState(back.state, t.state)) throw again();
      if (back.error || !back.code) throw new TeamError("invalid", "The calendar wasn't connected: the sign-in was cancelled or refused.");
      try {
        const got = await oauth.exchange(t.provider, back.code, t.verifier);
        const [had] = t.calendarId ? await db.select().from(calendars).where(and(eq(calendars.id, t.calendarId), mine(s))) : [];
        if (t.calendarId && !had) throw notFound();
        if (had && had.address !== got.address) throw new TeamError("invalid", `That was ${got.address}. Sign in as ${had.address} to connect this calendar again.`);
        await calendarApi(t.provider, options?.fetch).check(got.accessToken);
        const id = had?.id ?? newId("cal");
        const connected = { secret: secrets.seal(got.refreshToken, id), ...sealed(id, got) };
        if (had) await db.update(calendars).set({ ...connected, signedOutAt: null, lastError: null, failures: 0, nextSyncAt: null }).where(eq(calendars.id, id));
        else {
          const rows = await db.insert(calendars).values({ id, workspaceId: s.workspaceId, ownerId: s.user.id, provider: t.provider, address: got.address, ...connected }).onConflictDoNothing().returning({ id: calendars.id });
          if (!rows.length) throw new TeamError("conflict", "That calendar is already connected. If it needs connecting again, use “Connect again” beside it.");
        }
        return id;
      } catch (e) {
        if (e instanceof SignedOut) throw again();
        if (e instanceof CalendarProblem) throw new TeamError("invalid", e.kind === "away" ? e.message : `${PROVIDER_NAME[t.provider]} accepted the sign-in, but didn't give access to the calendar. Try again, and accept everything it asks for.`);
        if (e instanceof MailProblem) throw new TeamError("invalid", e.message);
        throw e;
      }
    },

    /**
     * Forgets a calendar and its tokens. Private copies of its events go from
     * here; shared ones, and any it never received, stay as ordinary events.
     * Nothing changes in the calendar itself.
     */
    async disconnect(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [c] = await tx.select().from(calendars).where(and(eq(calendars.id, id), mine(s))).for("update");
        if (!c) throw notFound();
        // An account's other calendars go with it.
        for (const one of [c, ...(await tx.select().from(calendars).where(eq(calendars.accountId, id)).for("update"))]) {
          const copies = await tx.select({ id: events.id }).from(events).where(and(inCalendar(one), isNotNull(events.ownerId), isNotNull(events.remote)));
          await core.forget(tx, "event", copies.map((e) => e.id));
          await tx.delete(events).where(and(inCalendar(one), isNotNull(events.ownerId), isNotNull(events.remote)));
          await tx.update(events).set({ calendarId: null, externalId: null, remote: null, syncError: null, syncedRev: events.rev }).where(inCalendar(one));
        }
        await tx.delete(calendars).where(eq(calendars.id, id));
        await core.emit(tx, s, "events");
      });
    },

    /** Syncs this person's calendars now, or without `now` just those that are due or have something to send. */
    async sync(session: Session | null, now = true): Promise<void> {
      const s = core.allow(session, "viewer");
      await Promise.all((await db.select({ id: calendars.id }).from(calendars).where(mine(s))).map((c) => sync(c.id, now)));
    },

    /** Worker: syncs every calendar that's due, or has something to send. */
    async syncAll(): Promise<void> {
      const ready = await db.select({ id: calendars.id }).from(calendars).where(and(isNull(calendars.signedOutAt), due(new Date())));
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          for (let c = ready.shift(); c; c = ready.shift()) await sync(c.id);
        }),
      );
    },
  };
}
