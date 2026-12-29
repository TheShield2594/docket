/**
 * Booking pages: people outside pick a free time without an account. They only
 * ever learn which times are open. Never what's in anyone's calendar, that it's
 * an event that makes a time unavailable, or whose it is.
 *
 * A booking is an ordinary event with a guest, made as the page's owner, so the
 * invitation, and the guest's answer to it, work as for any other event.
 */
import { randomBytes } from "node:crypto";
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, desc, eq, gt, inArray, isNull, lt, lte, max, ne, or, sql } from "drizzle-orm";
import { BOOKING_LIMITS, BOOKING_MODES, clampDays, isFree, OFFICE_HOURS, openStarts, type BookingMode, type BookingQuestion, type Busy, type HostHours, type SpecialHours, type WeekHours } from "../booking";
import { LIMITS } from "../model";
import { addDays, DAY, dayOf, fromLocal, validZone } from "../time";
import { optional, required, TeamError, type Core, type Tx } from "./core";
import { availability, bookingPages, bookings, calendarPrefs, eventGuests, events, type AvailabilityRow, type BookingPageRow, type BookingRow, type EventRow, mailboxes } from "./db/schema";
import { openTo } from "./team-calendars";
import type { BookingDesk, ForGuest } from "./events";
import { parseAddresses } from "./mail/index";

export interface AvailabilityInput {
  tz: string;
  hours: WeekHours;
  bufferBefore: number;
  bufferAfter: number;
  noticeHours: number;
  /** Leave out to keep what's there. */
  special?: SpecialHours | undefined;
}
export interface PageInput {
  title: string;
  slug: string;
  intro?: string | undefined;
  location?: string | undefined;
  mode: string;
  /** For a page with more than one person. */
  hosts?: string[] | undefined;
  durations: number[];
  daysAhead: number;
  tz: string;
  mailboxId: string;
  perDay?: number | null | undefined;
  questions?: BookingQuestion[] | undefined;
}
export interface BookingPageView extends BookingPageRow {
  ownerName: string;
  hostNames: string[];
  /** Whether this person can change it. */
  canChange: boolean;
  /** Why nobody can book on it just now. */
  problem: string | null;
}
/** All that someone outside is told about a page. */
export interface PublicPage {
  title: string;
  intro: string;
  location: string;
  /** Who it's with, when that's settled beforehand. */
  with: string[];
  durations: number[];
  tz: string;
  /** The last day that can be booked. */
  lastDay: string;
  questions: BookingQuestion[];
}
/** What a guest sees of their own booking, by the link in their mail. */
export interface PublicBooking {
  title: string;
  with: string[];
  location: string;
  startsAt: Date;
  endsAt: Date;
  tz: string;
  state: "booked" | "cancelled" | "over";
  /** Null when the page has closed, so it can only be cancelled. */
  move: { minutes: number; lastDay: string } | null;
}
/** A booking, for the people it's with. */
export interface BookedView {
  id: string;
  page: string | null;
  name: string;
  email: string;
  startsAt: Date;
  endsAt: Date;
  with: string[];
  note: string;
  answers: { question: string; answer: string }[];
  cancelled: boolean;
  missed: boolean;
}
export interface TeamTimes {
  people: { id: string; name: string; busy: Busy[]; /** Only what everyone can see is counted: they don't share the rest. */ partly: boolean }[];
  /** When everyone's free, in the hours they've set, or office hours. */
  free: Date[];
}
export interface BookingInput {
  minutes: number;
  startsAt: Date;
  name: string;
  email: string;
  note?: string | undefined;
  /** To each of the page's questions, in order. */
  answers?: string[] | undefined;
  /** The questions as the guest saw them. */
  asked?: string[] | undefined;
}

const TAKEN = "That time has just been taken. Choose another.";
const closed = () => new TeamError("not_found", "This page isn't taking bookings.");
const whole = (n: number, from: number, to: number, what: string): number => {
  if (!Number.isInteger(n) || n < from || n > to) throw new TeamError("invalid", `${what} has to be a whole number from ${from} to ${to}.`);
  return n;
};
/** A stranger's words can't link to things here, or tell anyone they've been mentioned. */
const plain = (s: string): string => s.replace(/@\[/g, "@ [");

export function createBookings(core: Core, desk: BookingDesk) {
  const { db } = core;
  const noPage = () => new TeamError("not_found", "That booking page doesn't exist any more.");

  /** Acts as a page's owner, if they're still here and may still make events. */
  function ownerOf(p: Pick<BookingPageRow, "ownerId" | "workspaceId">): Session | null {
    const [m] = core.members({ user: { id: p.ownerId, name: "", email: "" }, workspaceId: p.workspaceId }).filter((x) => x.user.id === p.ownerId);
    return m && m.role !== "viewer" ? { user: m.user, workspaceId: p.workspaceId } : null;
  }

  function checkHours(hours: WeekHours): WeekHours {
    const ok = Array.isArray(hours) && hours.length === 7 && hours.every((day) => day.length <= BOOKING_LIMITS.ranges && day.every(([a, b], i) => Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b <= 1440 && a < b && (i === 0 || day[i - 1]![1] <= a)));
    if (!ok) throw new TeamError("invalid", "Write each day's hours like 9:00 AM-12:30 PM or 13:30-17:00, or leave it empty.");
    return hours;
  }

  /** What's needed to say when a page's people are free between two times. Someone who hasn't set their hours, or has left, never is. */
  async function hostsOf(tx: Tx, p: Pick<BookingPageRow, "ownerId" | "workspaceId" | "hosts" | "mode">, from: Date, to: Date, except?: string): Promise<HostHours[]> {
    const s = ownerOf(p);
    if (!s) return [];
    const here = p.hosts.filter((h) => core.members(s).some((m) => m.user.id === h));
    const rows = here.length ? await tx.select().from(availability).where(and(eq(availability.workspaceId, p.workspaceId), inArray(availability.userId, here))) : [];
    // "All of us" can't happen without one of them.
    if (p.mode === "all" && rows.length < p.hosts.length) return [];
    const by = new Map(rows.map((r) => [r.userId, r]));
    const busy = await desk.busy(tx, p.workspaceId, rows.map((r) => r.userId), from, to, (id) => by.get(id)!.tz, { except });
    return rows.map((r) => ({ id: r.userId, tz: r.tz, hours: r.hours, special: r.special, before: r.bufferBefore, after: r.bufferAfter, noticeHours: r.noticeHours, busy: busy.get(r.userId)! }));
  }

  async function openPage(tx: Tx, slug: string): Promise<{ page: BookingPageRow; owner: Session }> {
    const [page] = await tx.select().from(bookingPages).where(eq(bookingPages.slug, slug.toLowerCase()));
    const owner = page?.isOpen && page.mailboxId ? ownerOf(page) : null;
    if (!page || !owner) throw closed();
    return { page, owner };
  }

  async function starts(tx: Tx, p: BookingPageRow, minutes: number, from: string, days: number, now: Date, except?: string): Promise<Date[]> {
    if (!except && !p.durations.includes(minutes)) throw new TeamError("invalid", "Choose one of the lengths offered.");
    const range = clampDays(from, days, { tz: p.tz, now, daysAhead: p.daysAhead });
    if (!range.days) return [];
    const hosts = await hostsOf(tx, p, new Date(fromLocal(`${range.from}T00:00`, p.tz).getTime() - DAY), new Date(fromLocal(`${addDays(range.from, range.days)}T00:00`, p.tz).getTime() + 2 * DAY), except);
    const open = openStarts({ hosts, mode: p.mode, minutes, tz: p.tz, ...range, now: now.getTime() });
    if (!p.perDay || !open.length) return open;
    const had = await tx.select({ at: events.startsAt }).from(bookings).innerJoin(events, eq(events.id, bookings.eventId)).where(and(eq(bookings.pageId, p.id), isNull(bookings.cancelledAt), except ? ne(events.id, except) : undefined, gt(events.startsAt, new Date(open[0]!.getTime() - 2 * DAY)), lt(events.startsAt, new Date(open.at(-1)!.getTime() + 2 * DAY))));
    const on = new Map<string, number>();
    for (const { at } of had) on.set(dayOf(at, p.tz), (on.get(dayOf(at, p.tz)) ?? 0) + 1);
    return open.filter((d) => (on.get(dayOf(d, p.tz)) ?? 0) < p.perDay!);
  }

  /** Whose turn it is: whoever has had the fewest from this page lately, then whoever has waited longest. */
  async function nextUp(tx: Tx, p: BookingPageRow, free: string[], now: Date): Promise<string> {
    const had = await tx
      .select({ id: bookings.hostId, n: count(), last: max(bookings.createdAt) })
      .from(bookings)
      .where(and(eq(bookings.pageId, p.id), gt(bookings.createdAt, new Date(now.getTime() - 90 * DAY))))
      .groupBy(bookings.hostId);
    const of = (id: string) => had.find((x) => x.id === id);
    return [...free].sort((a, b) => (of(a)?.n ?? 0) - (of(b)?.n ?? 0) || (of(a)?.last?.getTime() ?? 0) - (of(b)?.last?.getTime() ?? 0) || p.hosts.indexOf(a) - p.hosts.indexOf(b))[0]!;
  }

  async function mayChange(tx: Tx, s: Session, id: string): Promise<BookingPageRow> {
    const [p] = await tx.select().from(bookingPages).where(and(eq(bookingPages.id, id), eq(bookingPages.workspaceId, s.workspaceId))).for("update");
    if (!p) throw noPage();
    return p;
  }
  function checkSpecial(special: SpecialHours): SpecialHours {
    const days = Object.keys(special);
    if (days.length > BOOKING_LIMITS.special || days.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)))) throw new TeamError("invalid", "Write each day on its own line, like 2027-05-04 10:00 AM-12:00 PM, or 2027-05-05 off.");
    for (const d of days) checkHours([special[d]!, [], [], [], [], [], []]);
    // Days gone by are only in the way.
    return Object.fromEntries(Object.entries(special).filter(([d]) => d >= addDays(new Date().toISOString().slice(0, 10), -2)));
  }

  /** Bookings for the same person wait for each other, whatever page they're on. In one order, so two can't wait both ways. */
  async function hold(tx: Tx, hosts: string[]) {
    for (const h of [...hosts].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`booking ${h}`}, 0))`);
  }

  /** Bookings from one page wait for each other too, as it can have a limit for each day. Always before `hold`. */
  const holdPage = (tx: Tx, id: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`booking page ${id}`}, 0))`);
  /** Moving, cancelling and editing an event wait for each other. What's read after this is what they left. */
  async function holdEvent(tx: Tx, e: EventRow) {
    // Its mailbox first, as arriving mail does.
    if (e.mailboxId) await tx.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, e.mailboxId)).for("key share");
    await tx.select({ id: events.id }).from(events).where(eq(events.id, e.id)).for("update");
  }

  /** A guest's own booking, by the secret in their link. */
  async function byToken(tx: Tx, token: string): Promise<{ b: BookingRow; e: EventRow; p: BookingPageRow | null; owner: ForGuest }> {
    const gone = () => new TeamError("not_found", "This booking doesn't exist any more.");
    if (!/^[\w-]{20,64}$/.test(token)) throw gone();
    const [row] = await tx.select({ b: bookings, e: events, p: bookingPages }).from(bookings).innerJoin(events, eq(events.id, bookings.eventId)).leftJoin(bookingPages, eq(bookingPages.id, bookings.pageId)).where(eq(bookings.token, token));
    const owner = row && ownerOf({ ownerId: row.e.createdBy, workspaceId: row.e.workspaceId });
    if (!row || !owner) throw gone();
    return { ...row, owner: { ...owner, forGuest: true } };
  }
  /** The page as it is for a booking that's made: with the same people, all of them, for as long as it was. */
  const asBooked = (p: BookingPageRow, e: EventRow): BookingPageRow => ({ ...p, hosts: e.attendees, mode: "all" });
  const canMove = (p: BookingPageRow | null, e: EventRow): p is BookingPageRow => !!p?.isOpen && !!e.mailboxId && e.attendees.length > 0;
  const stillOn = (b: BookingRow, e: EventRow, now: Date) => {
    if (b.cancelledAt) throw new TeamError("invalid", "This booking is cancelled.");
    if (e.startsAt <= now) throw new TeamError("invalid", "This has started already, so it can't be changed here.");
  };

  const isAdmin = (s: Session) => core.members(s).some((m) => m.user.id === s.user.id && m.role === "admin");

  return {
    /** This person's own hours. `null` until they've set them, which is also when they can first be booked. */
    async availability(session: Session | null): Promise<AvailabilityRow | null> {
      const s = core.allow(session, "viewer");
      return (await db.select().from(availability).where(and(eq(availability.workspaceId, s.workspaceId), eq(availability.userId, s.user.id))))[0] ?? null;
    },

    async setAvailability(session: Session | null, input: AvailabilityInput): Promise<void> {
      const s = core.allow(session, "editor");
      const set = {
        tz: validZone(input.tz),
        hours: checkHours(input.hours),
        bufferBefore: whole(input.bufferBefore, 0, BOOKING_LIMITS.buffer, "The time kept free before"),
        bufferAfter: whole(input.bufferAfter, 0, BOOKING_LIMITS.buffer, "The time kept free after"),
        noticeHours: whole(input.noticeHours, 0, BOOKING_LIMITS.noticeHours, "The notice, in hours,"),
        ...(input.special ? { special: checkSpecial(input.special) } : {}),
        updatedAt: new Date(),
      };
      await db.insert(availability).values({ workspaceId: s.workspaceId, userId: s.user.id, ...set }).onConflictDoUpdate({ target: [availability.workspaceId, availability.userId], set });
    },

    /** Stops anyone booking this person, on any page. */
    async clearAvailability(session: Session | null): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.delete(availability).where(and(eq(availability.workspaceId, s.workspaceId), eq(availability.userId, s.user.id)));
    },

    /** Who can be put on a page: people who have set their hours. */
    async bookable(session: Session | null): Promise<string[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ id: availability.userId }).from(availability).where(eq(availability.workspaceId, s.workspaceId));
      return rows.map((r) => r.id).filter((id) => core.members(s).some((m) => m.user.id === id));
    },

    async pages(session: Session | null): Promise<BookingPageView[]> {
      const s = core.allow(session, "viewer");
      const [rows, ready] = await Promise.all([db.select().from(bookingPages).where(eq(bookingPages.workspaceId, s.workspaceId)).orderBy(asc(bookingPages.createdAt)), this.bookable(s)]);
      return rows.map((p) => {
        const waiting = p.hosts.filter((h) => !ready.includes(h)).map((h) => core.nameOf(s, h)!);
        const stuck = p.mode === "all" ? waiting.length > 0 : waiting.length === p.hosts.length;
        const problem = !ownerOf(p) ? "The person whose page this is can't make events any more." : !p.mailboxId ? "The mailbox it sent invitations from is gone. Choose another." : stuck ? `Waiting for ${waiting.join(" and ")} to set their hours.` : null;
        return { ...p, ownerName: core.nameOf(s, p.ownerId)!, hostNames: p.hosts.map((h) => core.nameOf(s, h)!), canChange: p.ownerId === s.user.id, problem };
      });
    },

    /** Makes a page, or changes one of this person's own: it sends mail as them. */
    async savePage(session: Session | null, id: string | null, input: PageInput): Promise<BookingPageRow> {
      const s = core.allow(session, "editor");
      const slug = input.slug.trim().toLowerCase();
      if (!/^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$/.test(slug)) throw new TeamError("invalid", "The address can have 3 to 60 letters, digits and dashes.");
      if (!Object.hasOwn(BOOKING_MODES, input.mode)) throw new TeamError("invalid", "Choose who the booking is with.");
      const mode = input.mode as BookingMode;
      const hosts = mode === "one" ? [s.user.id] : [...new Set(input.hosts ?? [])];
      for (const h of hosts) core.mustBeMember(s, h);
      if (mode !== "one" && (hosts.length < 2 || hosts.length > BOOKING_LIMITS.hosts)) throw new TeamError("invalid", `Choose 2 to ${BOOKING_LIMITS.hosts} people.`);
      const durations = [...new Set(input.durations)].sort((a, b) => a - b);
      if (!durations.length || durations.length > BOOKING_LIMITS.durations) throw new TeamError("invalid", `Give 1 to ${BOOKING_LIMITS.durations} lengths, in minutes.`);
      for (const d of durations) whole(d, BOOKING_LIMITS.minMinutes, BOOKING_LIMITS.maxMinutes, "Each length, in minutes,");
      const set = { slug, title: required(input.title, "The title", 120), intro: optional(input.intro, "The introduction", BOOKING_LIMITS.intro), location: optional(input.location, "The place", LIMITS.title), mode, hosts, durations, daysAhead: whole(input.daysAhead, 1, BOOKING_LIMITS.daysAhead, "How many days ahead"), tz: validZone(input.tz), perDay: input.perDay ? whole(input.perDay, 1, BOOKING_LIMITS.perDay, "How many bookings a day") : null, questions: (input.questions ?? []).filter((q) => q.question.trim()).map((q) => ({ question: required(q.question.replace(/\s+/g, " "), "Each question", BOOKING_LIMITS.question), needed: q.needed })) };
      if (set.questions.length > BOOKING_LIMITS.questions) throw new TeamError("invalid", `Ask ${BOOKING_LIMITS.questions} questions at most.`);
      return db.transaction(async (tx) => {
        const old = id ? await mayChange(tx, s, id) : null;
        if (old && old.ownerId !== s.user.id) throw new TeamError("invalid", "Only the person whose page this is can change it.");
        // Nobody else's time can be offered before they've said when. Those already on it may have stopped since.
        const ready = await this.bookable(s);
        const missing = hosts.filter((h) => h !== s.user.id && !ready.includes(h) && !old?.hosts.includes(h));
        if (missing.length) throw new TeamError("invalid", `${missing.map((h) => core.nameOf(s, h)).join(" and ")} can't be booked until they've set their hours.`);
        const mailboxId = (await desk.sendingBox(tx, s, input.mailboxId || undefined)).id;
        const [taken] = await tx.select({ id: bookingPages.id }).from(bookingPages).where(eq(bookingPages.slug, slug));
        if (taken && taken.id !== id) throw new TeamError("conflict", "That address is already used. Choose another.");
        const [row] = old ? await tx.update(bookingPages).set({ ...set, mailboxId }).where(eq(bookingPages.id, old.id)).returning() : await tx.insert(bookingPages).values({ id: newId("bkp"), workspaceId: s.workspaceId, ownerId: s.user.id, ...set, mailboxId }).returning();
        await core.emit(tx, s, "events");
        return row!;
      });
    },

    /** Its owner and admins can close a page. Only its owner can open it. */
    async setOpen(session: Session | null, id: string, isOpen: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const p = await mayChange(tx, s, id);
        if (p.ownerId !== s.user.id && (isOpen || !isAdmin(s))) throw new TeamError("invalid", "Only the person whose page this is can do that.");
        await tx.update(bookingPages).set({ isOpen }).where(eq(bookingPages.id, id));
        await core.emit(tx, s, "events");
      });
    },

    /** Takes a page away. What was booked stays in the calendar. */
    async removePage(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const p = await mayChange(tx, s, id);
        if (p.ownerId !== s.user.id) core.allow(s, "admin");
        await tx.delete(bookingPages).where(eq(bookingPages.id, id));
        await core.emit(tx, s, "events");
      });
    },

    /** Takes this person off a page someone else put them on. */
    async leavePage(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const p = await mayChange(tx, s, id);
        const hosts = p.hosts.filter((h) => h !== s.user.id);
        await tx.update(bookingPages).set({ hosts, ...(hosts.length && p.mode === "any" ? {} : { isOpen: false }) }).where(eq(bookingPages.id, id));
        await core.emit(tx, s, "events");
      });
    },

    /** Where an event came from, if it was booked. For whoever can see the event. */
    async of(session: Session | null, eventId: string): Promise<{ page: string | null; note: string; answers: { question: string; answer: string }[]; missed: boolean; cancelled: boolean } | null> {
      const s = core.allow(session, "viewer");
      await core.mustSee(s, { kind: "event", id: eventId });
      const [b] = await db.select({ note: bookings.note, page: bookingPages.title, answers: bookings.answers, missed: bookings.missed, cancelled: sql<boolean>`${bookings.cancelledAt} is not null` }).from(bookings).leftJoin(bookingPages, eq(bookingPages.id, bookings.pageId)).where(eq(bookings.eventId, eventId));
      return b ?? null;
    },

    /** Bookings with this person, or on their pages: the next ones first, or the latest that are over. */
    async booked(session: Session | null, past = false, now = new Date()): Promise<BookedView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ b: bookings, e: events, page: bookingPages.title })
        .from(bookings)
        .innerJoin(events, eq(events.id, bookings.eventId))
        .leftJoin(bookingPages, eq(bookingPages.id, bookings.pageId))
        .where(and(eq(events.workspaceId, s.workspaceId), or(isNull(events.ownerId), eq(events.ownerId, s.user.id)), openTo(db, s, events.teamCalendarId), or(eq(events.createdBy, s.user.id), sql`${events.attendees} @> ${JSON.stringify([s.user.id])}::jsonb`), past ? lte(events.endsAt, now) : gt(events.endsAt, now)))
        .orderBy(past ? desc(events.startsAt) : asc(events.startsAt))
        .limit(200);
      return rows.map(({ b, e, page }) => ({ id: e.id, page, name: b.name || e.title, email: b.email, startsAt: e.startsAt, endsAt: e.endsAt, with: e.attendees.map((a) => core.nameOf(s, a)!), note: b.note, answers: b.answers, cancelled: b.cancelledAt !== null, missed: b.missed }));
    },

    /** Notes that the guest didn't turn up, or that they did after all. */
    async setMissed(session: Session | null, eventId: string, missed: boolean, now = new Date()): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const [row] = await tx.select({ b: bookings, e: events }).from(bookings).innerJoin(events, eq(events.id, bookings.eventId)).where(and(eq(bookings.eventId, eventId), eq(events.workspaceId, s.workspaceId)));
        if (!row || (row.e.createdBy !== s.user.id && !row.e.attendees.includes(s.user.id))) throw new TeamError("not_found", "That isn't one of your bookings.");
        if (row.b.cancelledAt || row.e.startsAt > now) throw new TeamError("invalid", "Only for a booking that has started, and wasn't cancelled.");
        await tx.update(bookings).set({ missed }).where(eq(bookings.eventId, eventId));
        await core.emit(tx, s, "events", eventId);
      });
    },

    /** When these people are taken, and when they're all free. Only ever times, never what they're for. */
    async teamTimes(session: Session | null, o: { people: string[]; minutes: number; from: string; days: number; tz: string; except?: string | undefined }, now = new Date()): Promise<TeamTimes> {
      const s = core.allow(session, "viewer");
      const people = [...new Set(o.people)];
      if (people.length > BOOKING_LIMITS.hosts) throw new TeamError("invalid", `Free times can be found for ${BOOKING_LIMITS.hosts} people at most.`);
      for (const id of people) core.mustBeMember(s, id);
      const minutes = whole(o.minutes, 1, 1440, "The length, in minutes,");
      const tz = validZone(o.tz);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(o.from) || Number.isNaN(Date.parse(o.from))) throw new TeamError("invalid", "Choose a day.");
      const days = Math.max(1, Math.min(o.days, 14));
      if (!people.length) return { people: [], free: [] };
      const [hours, prefs] = await Promise.all([
        db.select().from(availability).where(and(eq(availability.workspaceId, s.workspaceId), inArray(availability.userId, people))),
        db.select().from(calendarPrefs).where(and(eq(calendarPrefs.workspaceId, s.workspaceId), inArray(calendarPrefs.userId, people))),
      ]);
      const by = new Map(hours.map((h) => [h.userId, h]));
      const zoneOf = (id: string) => by.get(id)?.tz ?? tz;
      const partly = (id: string) => id !== s.user.id && !prefs.find((p) => p.userId === id)?.shareBusy;
      const [from, to] = [fromLocal(`${o.from}T00:00`, tz), fromLocal(`${addDays(o.from, days)}T00:00`, tz)];
      const busy = await desk.busy(db, s.workspaceId, people, from, to, zoneOf, { openly: partly, asker: s, except: o.except });
      const hosts = people.map((id): HostHours => ({ id, tz: zoneOf(id), hours: by.get(id)?.hours ?? OFFICE_HOURS, special: by.get(id)?.special, before: 0, after: 0, noticeHours: 0, busy: busy.get(id)! }));
      return {
        people: people.map((id) => ({ id, name: core.nameOf(s, id)!, busy: busy.get(id)!.filter((b) => b.start < to.getTime() && b.end > from.getTime()).sort((a, b) => a.start - b.start), partly: partly(id) })),
        free: openStarts({ hosts, mode: "all", minutes, tz, from: o.from, days, now: now.getTime() }),
      };
    },

    /* ---- For anyone, without a session ---- */

    async publicPage(slug: string, now = new Date()): Promise<PublicPage> {
      const { page: p, owner } = await openPage(db, slug);
      return { title: p.title, intro: p.intro, location: p.location, with: p.mode === "any" ? [] : p.hosts.map((h) => core.nameOf(owner, h)!), durations: p.durations, tz: p.tz, lastDay: addDays(dayOf(now, p.tz), p.daysAhead), questions: p.questions };
    },

    /** The times that can be booked from a day on, by the page's clock. */
    async openTimes(slug: string, o: { minutes: number; from: string; days: number }, now = new Date()): Promise<Date[]> {
      const { page } = await openPage(db, slug);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(o.from) || Number.isNaN(Date.parse(o.from)) || !Number.isInteger(o.days)) throw new TeamError("invalid", "Choose a day.");
      return starts(db, page, o.minutes, o.from, o.days, now);
    },

    async book(slug: string, input: BookingInput, now = new Date()): Promise<{ title: string; with: string[]; startsAt: Date; endsAt: Date; location: string }> {
      const name = required(plain(input.name).replace(/\s+/g, " "), "Your name", BOOKING_LIMITS.name);
      // It goes out in a mail from here, to an address nobody has checked.
      if (/[/<>\\@:]|www\.|\p{L}{2,}\.\p{L}{2,}/iu.test(name)) throw new TeamError("invalid", "Your name can't have an address or link in it.");
      const [guest, ...more] = parseAddresses(input.email, "Your email address");
      if (!guest || more.length) throw new TeamError("invalid", "Enter one email address, like name@example.com.");
      const note = optional(plain(input.note ?? ""), "Your message", BOOKING_LIMITS.note);
      const start = input.startsAt.getTime();
      if (Number.isNaN(start)) throw new TeamError("invalid", "Choose a time.");
      const { page: found } = await openPage(db, slug);
      return db.transaction(async (tx) => {
        await holdPage(tx, found.id);
        await hold(tx, found.hosts);
        const { page: p, owner } = await openPage(tx, slug);
        // Someone was added while we waited: their bookings aren't held, so start again.
        if (p.hosts.some((h) => !found.hosts.includes(h))) throw new TeamError("conflict", TAKEN);
        // Answers come in order, so they'd end up under the wrong questions.
        if (input.asked && JSON.stringify(input.asked) !== JSON.stringify(p.questions.map((q) => q.question))) throw new TeamError("invalid", "The questions on this page have just changed. Copy what you've written, then reload the page to see them.");
        const answers = p.questions.map((q, i) => ({ question: q.question, answer: optional(plain(input.answers?.[i] ?? ""), "Each answer", BOOKING_LIMITS.answer) }));
        const unanswered = p.questions.find((q, i) => q.needed && !answers[i]!.answer);
        if (unanswered) throw new TeamError("invalid", `Answer “${unanswered.question}”.`);
        const end = start + input.minutes * 60_000;
        // Offered just now, by the same rules as the page used.
        const day = new Date(start - DAY).toISOString().slice(0, 10);
        if (!(await starts(tx, p, input.minutes, day, 3, now)).some((d) => d.getTime() === start)) throw new TeamError("conflict", TAKEN);
        const hosts = await hostsOf(tx, p, new Date(start - DAY), new Date(end + DAY));
        const turn = p.mode === "any" ? await nextUp(tx, p, hosts.filter((h) => isFree(h, start, end, now.getTime())).map((h) => h.id), now) : null;
        const attendees = turn ? [turn] : p.hosts;
        const event = await desk.make(tx, owner, {
          title: `${p.title}: ${name}`,
          body: "",
          location: p.location,
          startsAt: input.startsAt,
          endsAt: new Date(end),
          tz: p.tz,
          attendees,
          guests: guest.address,
          mailboxId: p.mailboxId!,
        }, true, (e) => tx.insert(bookings).values({ eventId: e.id, pageId: p.id, hostId: turn, note, answers: answers.filter((a) => a.answer), email: guest.address, name, token: randomBytes(24).toString("base64url"), createdAt: now }));
        await tx.update(eventGuests).set({ name }).where(eq(eventGuests.eventId, event.id));
        // From nobody here, so the page's owner hears of it too.
        for (const who of attendees) await core.notify(tx, { workspaceId: p.workspaceId }, who, "booked", { kind: "event", id: event.id }, `${name} booked ${p.title}`);
        return { title: p.title, with: attendees.map((a) => core.nameOf(owner, a)!), startsAt: event.startsAt, endsAt: event.endsAt, location: p.location };
      });
    },

    /** A guest's booking, by the link in their mail. Whoever has the link is taken to be the guest. */
    async guestBooking(token: string, now = new Date()): Promise<PublicBooking> {
      const { b, e, p, owner } = await byToken(db, token);
      const state = b.cancelledAt ? "cancelled" : e.startsAt <= now ? "over" : "booked";
      return {
        title: p?.title ?? e.title,
        with: e.attendees.map((a) => core.nameOf(owner, a)!),
        location: e.location,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        tz: p?.tz ?? e.tz,
        state,
        move: state === "booked" && canMove(p, e) ? { minutes: Math.round((e.endsAt.getTime() - e.startsAt.getTime()) / 60_000), lastDay: addDays(dayOf(now, p.tz), p.daysAhead) } : null,
      };
    },

    /** Times a guest can move their booking to. The one they have doesn't count against them. */
    async guestTimes(token: string, o: { from: string; days: number }, now = new Date()): Promise<Date[]> {
      const { b, e, p } = await byToken(db, token);
      stillOn(b, e, now);
      if (!canMove(p, e)) throw closed();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(o.from) || Number.isNaN(Date.parse(o.from)) || !Number.isInteger(o.days)) throw new TeamError("invalid", "Choose a day.");
      const minutes = Math.round((e.endsAt.getTime() - e.startsAt.getTime()) / 60_000);
      return (await starts(db, asBooked(p, e), minutes, o.from, o.days, now, e.id)).filter((d) => d.getTime() !== e.startsAt.getTime());
    },

    async guestMove(token: string, startsAt: Date, now = new Date()): Promise<void> {
      if (Number.isNaN(startsAt.getTime())) throw new TeamError("invalid", "Choose a time.");
      const found = await byToken(db, token);
      await db.transaction(async (tx) => {
        if (found.b.pageId) await holdPage(tx, found.b.pageId);
        await hold(tx, found.e.attendees);
        await holdEvent(tx, found.e);
        const { b, e, p, owner } = await byToken(tx, token);
        stillOn(b, e, now);
        if (!canMove(p, e)) throw closed();
        if (e.attendees.some((h) => !found.e.attendees.includes(h))) throw new TeamError("conflict", TAKEN);
        const long = e.endsAt.getTime() - e.startsAt.getTime();
        const day = new Date(startsAt.getTime() - DAY).toISOString().slice(0, 10);
        if (!(await starts(tx, asBooked(p, e), Math.round(long / 60_000), day, 3, now, e.id)).some((d) => d.getTime() === startsAt.getTime())) throw new TeamError("conflict", TAKEN);
        await desk.change(tx, owner, e.id, { title: e.title, body: e.body, location: e.location, attendees: e.attendees, startsAt, endsAt: new Date(startsAt.getTime() + long) });
        for (const who of e.attendees) await core.notify(tx, { workspaceId: e.workspaceId }, who, "booked", { kind: "event", id: e.id }, `${b.name || "The guest"} moved ${p.title}`);
      });
    },

    async guestCancel(token: string, now = new Date()): Promise<void> {
      const found = await byToken(db, token);
      await db.transaction(async (tx) => {
        await holdEvent(tx, found.e);
        const { b, e, p, owner } = await byToken(tx, token);
        stillOn(b, e, now);
        const done = await tx.update(bookings).set({ cancelledAt: now }).where(and(eq(bookings.eventId, e.id), isNull(bookings.cancelledAt))).returning({ id: bookings.eventId });
        if (!done.length) return;
        await desk.callOff(tx, owner, e.id);
        for (const who of e.attendees) await core.notify(tx, { workspaceId: e.workspaceId }, who, "booked", { kind: "event", id: e.id }, `${b.name || "The guest"} cancelled ${p?.title ?? "their booking"}`);
      });
    },
  };
}
