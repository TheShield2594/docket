/**
 * Booking pages: people outside pick a free time without an account. They only
 * ever learn which times are open. Never what's in anyone's calendar, that it's
 * an event that makes a time unavailable, or whose it is.
 *
 * A booking is an ordinary event with a guest, made as the page's owner, so the
 * invitation, and the guest's answer to it, work as for any other event.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, count, eq, gt, inArray, max, sql } from "drizzle-orm";
import { BOOKING_LIMITS, BOOKING_MODES, clampDays, isFree, OFFICE_HOURS, openStarts, type BookingMode, type HostHours, type WeekHours } from "../booking";
import { LIMITS } from "../model";
import { addDays, DAY, dayOf, fromLocal, validZone } from "../time";
import { optional, required, TeamError, type Core, type Tx } from "./core";
import { availability, bookingPages, bookings, eventGuests, type AvailabilityRow, type BookingPageRow } from "./db/schema";
import type { BookingDesk } from "./events";
import { parseAddresses } from "./mail/index";

export interface AvailabilityInput {
  tz: string;
  hours: WeekHours;
  bufferBefore: number;
  bufferAfter: number;
  noticeHours: number;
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
}
export interface BookingInput {
  minutes: number;
  startsAt: Date;
  name: string;
  email: string;
  note?: string | undefined;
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
  function ownerOf(p: BookingPageRow): Session | null {
    const [m] = core.members({ user: { id: p.ownerId, name: "", email: "" }, workspaceId: p.workspaceId }).filter((x) => x.user.id === p.ownerId);
    return m && m.role !== "viewer" ? { user: m.user, workspaceId: p.workspaceId } : null;
  }

  function checkHours(hours: WeekHours): WeekHours {
    const ok = Array.isArray(hours) && hours.length === 7 && hours.every((day) => day.length <= BOOKING_LIMITS.ranges && day.every(([a, b], i) => Number.isInteger(a) && Number.isInteger(b) && a >= 0 && b <= 1440 && a < b && (i === 0 || day[i - 1]![1] <= a)));
    if (!ok) throw new TeamError("invalid", "Write each day's hours like 09:00-12:30, 13:30-17:00, or leave it empty.");
    return hours;
  }

  /** What's needed to say when a page's people are free between two times. Someone who hasn't set their hours, or has left, never is. */
  async function hostsOf(tx: Tx, p: BookingPageRow, from: Date, to: Date): Promise<HostHours[]> {
    const s = ownerOf(p);
    if (!s) return [];
    const here = p.hosts.filter((h) => core.members(s).some((m) => m.user.id === h));
    const rows = here.length ? await tx.select().from(availability).where(and(eq(availability.workspaceId, p.workspaceId), inArray(availability.userId, here))) : [];
    // "All of us" can't happen without one of them.
    if (p.mode === "all" && rows.length < p.hosts.length) return [];
    const by = new Map(rows.map((r) => [r.userId, r]));
    const busy = await desk.busy(tx, p.workspaceId, rows.map((r) => r.userId), from, to, (id) => by.get(id)!.tz);
    return rows.map((r) => ({ id: r.userId, tz: r.tz, hours: r.hours, before: r.bufferBefore, after: r.bufferAfter, noticeHours: r.noticeHours, busy: busy.get(r.userId)! }));
  }

  async function openPage(tx: Tx, slug: string): Promise<{ page: BookingPageRow; owner: Session }> {
    const [page] = await tx.select().from(bookingPages).where(eq(bookingPages.slug, slug.toLowerCase()));
    const owner = page?.isOpen && page.mailboxId ? ownerOf(page) : null;
    if (!page || !owner) throw closed();
    return { page, owner };
  }

  async function starts(tx: Tx, p: BookingPageRow, minutes: number, from: string, days: number, now: Date): Promise<Date[]> {
    if (!p.durations.includes(minutes)) throw new TeamError("invalid", "Choose one of the lengths offered.");
    const range = clampDays(from, days, { tz: p.tz, now, daysAhead: p.daysAhead });
    if (!range.days) return [];
    const hosts = await hostsOf(tx, p, new Date(fromLocal(`${range.from}T00:00`, p.tz).getTime() - DAY), new Date(fromLocal(`${addDays(range.from, range.days)}T00:00`, p.tz).getTime() + 2 * DAY));
    return openStarts({ hosts, mode: p.mode, minutes, tz: p.tz, ...range, now: now.getTime() });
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
      const set = { slug, title: required(input.title, "The title", 120), intro: optional(input.intro, "The introduction", BOOKING_LIMITS.intro), location: optional(input.location, "The place", LIMITS.title), mode, hosts, durations, daysAhead: whole(input.daysAhead, 1, BOOKING_LIMITS.daysAhead, "How many days ahead"), tz: validZone(input.tz) };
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
    async of(session: Session | null, eventId: string): Promise<{ page: string | null; note: string } | null> {
      const s = core.allow(session, "viewer");
      await core.mustSee(s, { kind: "event", id: eventId });
      const [b] = await db.select({ note: bookings.note, page: bookingPages.title }).from(bookings).leftJoin(bookingPages, eq(bookingPages.id, bookings.pageId)).where(eq(bookings.eventId, eventId));
      return b ?? null;
    },

    /* ---- For anyone, without a session ---- */

    async publicPage(slug: string, now = new Date()): Promise<PublicPage> {
      const { page: p, owner } = await openPage(db, slug);
      return { title: p.title, intro: p.intro, location: p.location, with: p.mode === "any" ? [] : p.hosts.map((h) => core.nameOf(owner, h)!), durations: p.durations, tz: p.tz, lastDay: addDays(dayOf(now, p.tz), p.daysAhead) };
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
        // Bookings for the same person wait for each other, whatever page they're on. In one order, so two can't wait both ways.
        for (const h of [...found.hosts].sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`booking ${h}`}, 0))`);
        const { page: p, owner } = await openPage(tx, slug);
        // Someone was added while we waited: their bookings aren't held, so start again.
        if (p.hosts.some((h) => !found.hosts.includes(h))) throw new TeamError("conflict", TAKEN);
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
        }, true);
        await tx.update(eventGuests).set({ name }).where(eq(eventGuests.eventId, event.id));
        await tx.insert(bookings).values({ eventId: event.id, pageId: p.id, hostId: turn, note, createdAt: now });
        // From nobody here, so the page's owner hears of it too.
        for (const who of attendees) await core.notify(tx, { workspaceId: p.workspaceId }, who, "booked", { kind: "event", id: event.id }, `${name} booked ${p.title}`);
        return { title: p.title, with: attendees.map((a) => core.nameOf(owner, a)!), startsAt: event.startsAt, endsAt: event.endsAt, location: p.location };
      });
    },
  };
}
