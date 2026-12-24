/**
 * The calendar. A repeating event is one row with a rule; a time that was changed
 * on its own is a row of its own that replaces it. People outside are invited by
 * mail, through a connected mailbox, and their calendars' answers come back to it.
 *
 * An event is seen by everyone in the workspace, or only by one person. One that's
 * also in someone's connected calendar (see calendars/) is theirs to change.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, ne, notExists, or, sql, type SQL } from "drizzle-orm";
import type { Busy } from "../booking";
import { LIMITS, type EntityRef } from "../model";
import { describeRule, fromRule, repeatProblem, times, toRule, wallTimes, type Repeat } from "../repeat";
import { outsideText } from "../text/index";
import { DAY, dayOf, fromWallClock, validZone, wallClock } from "../time";
import { like, optional, required, TeamError, type Core, type Tx } from "./core";
import { calendarDeletions, calendars, eventGuests, events, files, mailboxes, mailMessages, type CalendarRow, type EventGuestRow, type EventRow, type GuestStatus, type MailboxRow } from "./db/schema";
import { PROVIDER_NAME } from "./calendars/index";
import { readAnswers, writeInvitation, type IcsEvent, type IcsMethod } from "./ics";
import { parseAddresses, type Invitations } from "./mail/index";

export interface EventInput {
  title: string;
  body?: string | undefined;
  location?: string | undefined;
  startsAt: Date;
  endsAt: Date;
  /** The zone a repeating event keeps its time in. */
  tz?: string | undefined;
  attendees?: string[] | undefined;
  /** Null for once. Leave out to keep what's there. */
  repeat?: Repeat | null | undefined;
  /** Addresses of people outside, separated by commas or lines. Leave out to keep who's there. */
  guests?: string | undefined;
  /** Where invitations go out from. Needed for the first guests only. */
  mailboxId?: string | undefined;
  /** Only its maker can see it. Leave out to keep it as it is; a new event is for everyone unless it goes in a connected calendar. */
  isPrivate?: boolean | undefined;
  /** For a new event, one of this person's connected calendars to keep it in too. */
  calendarId?: string | undefined;
  /** Private files added while writing this. Those its text mentions are seen by whoever sees the event. */
  uploads?: string[] | undefined;
}
/** Which times of a repeating event a change is for. */
export type EventScope = "this" | "following" | "all";
export interface Which {
  scope?: EventScope | undefined;
  /** The time it's about: when it starts, or was going to. */
  at?: Date | undefined;
}
/** An event, or one time of a repeating one with its own start and end. */
export interface EventItem extends EventRow {
  at: Date | null;
  href: string;
}
export interface GuestView {
  email: string;
  name: string;
  status: GuestStatus;
  /** Why their last invitation didn't go out. */
  problem: string | null;
  threadId: string | null;
}
/** The connected calendar an event is also in. */
export interface EventCalendar {
  /** Google or Microsoft. */
  name: string;
  owner: string;
  mine: boolean;
  /** For its owner only: which account, and the event's page there. */
  address: string | null;
  url: string | null;
  /** The event itself can only be changed there. */
  locked: boolean;
  /** Only the details can't be changed here. */
  keepBody: boolean;
  /** A change made here hasn't got there yet. */
  waiting: boolean;
  problem: string | null;
}

const MAX_GUESTS = 100;
const ANSWERS: Record<GuestStatus, string> = { asked: "hasn't answered", accepted: "accepted", tentative: "might come", declined: "declined" };
const iso = (d: Date) => d.toISOString();

export function createEvents(core: Core, mail: Invitations) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That event doesn't exist, or it's in another workspace.");
  /** Everyone's events and this person's own private ones. Not even an admin sees another person's. */
  const visible = (s: Session) => and(eq(events.workspaceId, s.workspaceId), or(isNull(events.ownerId), eq(events.ownerId, s.user.id)));
  const mine = (s: Session, id: string) => and(eq(events.id, id), visible(s));
  const ref = (e: EventRow): EntityRef => ({ kind: "event", id: e.id, title: e.title, detail: e.rule ? "repeats" : dayOf(e.startsAt, e.tz), isPrivate: e.ownerId !== null, href: `/calendar/${e.id}` });

  core.register({
    kind: "event",
    resolve: async (tx, s, ids) => (await tx.select().from(events).where(and(visible(s), inArray(events.id, ids)))).map(ref),
    async read(tx, s, id) {
      const [e] = await tx.select().from(events).where(mine(s, id));
      if (!e) return null;
      const who = e.attendees.map((a) => core.nameOf(s, a)).join(", ");
      return { text: [e.title, `When: ${e.startsAt.toISOString()} to ${e.endsAt.toISOString()}${e.rule ? ", and repeats" : ""}`, ...(e.location ? [`Where: ${e.location}`] : []), ...(who ? [`Who: ${who}`] : []), "", outsideText(e.body)].join("\n").trim() };
    },
    // A time changed on its own is only worth finding separately if it's called something else.
    search: async (s, q, limit) =>
      (
        await db
          .select()
          .from(events)
          .where(and(visible(s), ilike(events.title, like(q)), or(isNull(events.seriesId), sql`${events.title} <> (SELECT m.title FROM team_events m WHERE m.id = ${events.seriesId})`)))
          .orderBy(desc(events.startsAt))
          .limit(limit)
      ).map(ref),
  });

  const hears = (e: { ownerId: string | null }) => (e.ownerId ? [e.ownerId] : undefined);
  const noGuests = (input: EventInput, had: EventGuestRow[] = []) => (input.guests === undefined ? !had.length : !input.guests.trim());

  /** Checks what's asked. `was` is the event being changed, or the one it's a time of. */
  function clean(s: Session, input: EventInput, was?: EventRow) {
    const title = required(input.title, "The title", LIMITS.title);
    if (Number.isNaN(input.startsAt.getTime()) || Number.isNaN(input.endsAt.getTime())) throw new TeamError("invalid", "Choose when it starts and ends.");
    if (input.endsAt <= input.startsAt) throw new TeamError("invalid", "The event has to end after it starts.");
    const isPrivate = input.isPrivate ?? (was ? was.ownerId !== null : input.calendarId !== undefined);
    if (isPrivate && was && was.createdBy !== s.user.id) throw new TeamError("invalid", "Only the person who made this event can make it private.");
    const attendees = isPrivate ? [s.user.id] : [...new Set(input.attendees ?? [])];
    for (const id of attendees) core.mustBeMember(s, id);
    return { title, body: optional(input.body, "The description", LIMITS.body), location: optional(input.location, "The place", LIMITS.title), startsAt: input.startsAt, endsAt: input.endsAt, attendees, ownerId: isPrivate ? s.user.id : null };
  }

  /** The rule to store, and when the last time ends. Refuses one that makes no sense. */
  function ruleFor(repeat: Repeat | null, startsAt: Date, endsAt: Date, tz: string) {
    if (!repeat) return { rule: null, seriesEndsAt: null };
    const problem = repeatProblem(startsAt, tz, repeat);
    if (problem) throw new TeamError("invalid", problem);
    const rule = toRule(repeat, tz);
    return { rule, seriesEndsAt: new Date(times(startsAt, tz, rule).at(-1)!.getTime() + (endsAt.getTime() - startsAt.getTime())) };
  }

  /** When a repeating event starts, leaving out times that were removed. Those changed on their own are still in it. */
  function slots(e: EventRow, from?: Date, to?: Date): Date[] {
    const gone = new Set(e.exdates);
    return times(e.startsAt, e.tz, e.rule!, from?.getTime(), to?.getTime()).filter((d) => !gone.has(iso(d)));
  }
  const at = (e: EventRow, slot: Date): EventItem => ({ ...e, startsAt: slot, endsAt: new Date(slot.getTime() + length(e)), at: slot, href: `/calendar/${e.id}?at=${iso(slot)}` });
  const whole = (e: EventRow): EventItem => ({ ...e, at: e.slot, href: `/calendar/${e.id}` });
  /** What a connected calendar says about an event is for its owner, who made it. */
  const redact = (s: Session, e: EventItem): EventItem => (e.createdBy === s.user.id ? e : { ...e, remote: null, sending: null, externalId: null, syncError: null });
  const length = (e: { startsAt: Date; endsAt: Date }) => e.endsAt.getTime() - e.startsAt.getTime();
  const changedOnes = (tx: Tx, id: string) => tx.select().from(events).where(eq(events.seriesId, id)).orderBy(asc(events.slot));
  const guestsOf = (tx: Tx, id: string) => tx.select().from(eventGuests).where(eq(eventGuests.eventId, id)).orderBy(asc(eventGuests.email));

  /** Holds the event, or the repeating one it's a time of, so changes happen one after another. */
  async function open(tx: Tx, s: Session, id: string) {
    const [found] = await tx.select({ seriesId: events.seriesId, mailboxId: events.mailboxId, calendarId: events.calendarId }).from(events).where(mine(s, id));
    if (!found) throw notFound();
    // The calendar before the event, as disconnecting it does.
    const calendar = found.calendarId ? await holdCalendar(tx, found.calendarId, s) : undefined;
    const [box] = found.seriesId ? await tx.select({ id: events.mailboxId }).from(events).where(eq(events.id, found.seriesId)) : [{ id: found.mailboxId }];
    // The mailbox first, as arriving mail does: the other way round, a change and an answer could each wait for the other.
    if (box?.id) await tx.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, box.id)).for("key share");
    const [main] = await tx.select().from(events).where(eq(events.id, found.seriesId ?? id)).for("update");
    const [row] = found.seriesId ? await tx.select().from(events).where(eq(events.id, id)) : [main];
    if (!main || !row || (main.ownerId && main.ownerId !== s.user.id)) throw notFound();
    if (main.calendarId && calendar?.ownerId !== s.user.id) throw new TeamError("invalid", "This event is in someone else's calendar, so only they can change it.");
    return { main, row };
  }

  const holdCalendar = async (tx: Tx, id: string, s: Session): Promise<CalendarRow | undefined> => (await tx.select().from(calendars).where(and(eq(calendars.id, id), eq(calendars.workspaceId, s.workspaceId))).for("key share"))[0];

  /** Refuses what an event that's private, all day or in a connected calendar can't have. */
  function mustFit(e: { calendarId: string | null; ownerId: string | null; allDay: boolean }, input: EventInput, had: EventGuestRow[] = []) {
    if (!noGuests(input, had)) {
      if (e.calendarId) throw new TeamError("invalid", "Guests can't be invited from here to an event in a connected calendar. Invite them in that calendar.");
      if (e.ownerId) throw new TeamError("invalid", "An event only you can see can't have guests. Let everyone see it, or take the guests off.");
      if (e.allDay) throw new TeamError("invalid", "Guests can't be invited to an all-day event yet.");
    }
    if (input.repeat && e.calendarId) throw new TeamError("invalid", "An event in a connected calendar can't be made to repeat from here. Make it repeat in that calendar.");
    if (input.repeat && e.allDay) throw new TeamError("invalid", "An all-day event can't repeat yet.");
    if (e.allDay && [input.startsAt, input.endsAt].some((d) => d.getTime() % DAY !== 0)) throw new TeamError("invalid", "An all-day event starts and ends at midnight.");
  }

  /** What the calendar it came from doesn't let anyone change from here. */
  function mustBeAllowed(e: EventRow, set: ReturnType<typeof clean>) {
    const same = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
    if (e.remote?.locked && (set.title !== e.title || !same(set.body, e.body) || set.location !== e.location || iso(set.startsAt) !== iso(e.startsAt) || iso(set.endsAt) !== iso(e.endsAt))) throw new TeamError("invalid", "This event can only be changed in the calendar it came from.");
    if (e.remote?.keepBody && !same(set.body, e.body)) throw new TeamError("invalid", "The details of this event can only be changed in the calendar it came from. The rest can be changed here.");
  }

  /** The time of a repeating event that's meant. */
  function slotOf(e: EventRow, wanted: Date | undefined): Date {
    if (!wanted) return slots(e)[0] ?? e.startsAt;
    const found = Number.isNaN(wanted.getTime()) ? undefined : slots(e, wanted, wanted)[0];
    if (!found) throw new TeamError("not_found", "That event doesn't happen at that time any more.");
    return found;
  }

  /**
   * The mailbox this event's invitations come from, if this person works from it.
   * Without it nobody could tell the guests, so the event can't be changed.
   */
  async function boxFor(tx: Tx, s: Session, main: EventRow, guests: EventGuestRow[]): Promise<MailboxRow | null> {
    if (!main.mailboxId || !guests.length) return null;
    try {
      return await mail.mustSeeBox(tx, s, main.mailboxId);
    } catch (e) {
      if (e instanceof TeamError) throw new TeamError("invalid", "Guests were invited to this from a mailbox you don't use, so you can't change it. Ask whoever made it.");
      throw e;
    }
  }

  const outside = (main: EventRow, e: EventRow, g: EventGuestRow): IcsEvent => ({
    title: e.title,
    body: outsideText(e.body),
    location: e.location,
    startsAt: e.startsAt,
    endsAt: e.endsAt,
    rule: e.rule,
    exdates: e.exdates.map((d) => new Date(d)),
    slot: e.slot ?? undefined,
    status: (e.slot && g.slots[iso(e.slot)]?.status) || g.status,
  });

  /** Mails each guest on their own, so they don't see each other's addresses. */
  async function tell(tx: Tx, s: Session, box: MailboxRow, main: EventRow, guests: EventGuestRow[], method: IcsMethod, parts: EventRow[], isNew: boolean) {
    const first = parts[0]!;
    const say = (d: Date) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: main.tz }).format(d);
    const what = method === "CANCEL" ? "Cancelled" : isNew ? "Invitation" : "Changed";
    const organiser = { name: box.ownerId ? s.user.name : box.name, address: box.address };
    const text = [
      method === "CANCEL" ? `${s.user.name} cancelled this event.` : isNew ? `${s.user.name} invites you to an event.` : `${s.user.name} changed this event.`,
      "",
      first.title,
      `When: ${say(first.startsAt)} (${main.tz.replaceAll("_", " ")})`,
      ...(first.rule ? [`Repeats: ${describeRule(first.rule, first.startsAt, main.tz)}`] : []),
      ...(first.location ? [`Where: ${first.location}`] : []),
      ...(first.body && method !== "CANCEL" ? ["", outsideText(first.body)] : []),
      ...(method === "CANCEL" ? [] : ["", "You can answer from your calendar."]),
    ].join("\n");
    for (const g of guests) {
      const to = { name: g.name, address: g.email };
      const ics = writeInvitation({ method, uid: main.uid, sequence: main.sequence, tz: main.tz, repeating: main.rule !== null, organiser, guest: to, now: new Date(), events: parts.map((p) => outside(main, p, g)) });
      const sent = await mail.queue(tx, s, box, { to: [to], subject: `${what}: ${first.title}`, text, threadId: g.threadId, calendar: { method, ics } });
      if (!g.threadId) await tx.update(eventGuests).set({ threadId: sent.threadId }).where(and(eq(eventGuests.eventId, g.eventId), eq(eventGuests.email, g.email)));
    }
  }

  function parseGuests(input: string, box: MailboxRow): { email: string; name: string }[] {
    const all = new Map(parseAddresses(input.replace(/[\r\n]+/g, ","), "The guests").map((a) => [a.address, { email: a.address, name: a.name }]));
    if (all.size > MAX_GUESTS) throw new TeamError("invalid", `Invite ${MAX_GUESTS} guests at most.`);
    if (all.has(box.address)) throw new TeamError("invalid", `${box.address} sends the invitations, so it can't be a guest too.`);
    return [...all.values()];
  }

  /** Checks a mailbox can send invitations: one that only works inside the platform can't reach anyone else. */
  async function sendingBox(tx: Tx, s: Session, id: string | undefined): Promise<MailboxRow> {
    if (!id) throw new TeamError("invalid", "Choose the mailbox to invite guests from.");
    const box = await mail.mustSeeBox(tx, s, id);
    if (box.transport === "local") throw new TeamError("invalid", "That mailbox only reaches people on this platform. Choose one that's connected to a mail account.");
    return box;
  }

  /** Brings the guest list up to date and tells everyone what they need to know. `main` is already saved. */
  async function invite(tx: Tx, s: Session, main: EventRow, had: EventGuestRow[], hadBox: MailboxRow | null, input: EventInput, o: { changed: boolean; moved: boolean; was?: EventRow }) {
    const wantsNone = input.guests !== undefined && !input.guests.trim();
    if (!had.length && (input.guests === undefined || wantsNone)) return;
    let box = hadBox;
    if (!box) {
      if (wantsNone) {
        await tx.delete(eventGuests).where(eq(eventGuests.eventId, main.id));
        return;
      }
      // Nobody has an invitation from this mailbox yet, so to them it's a new event.
      box = await sendingBox(tx, s, input.mailboxId);
      [main] = (await tx.update(events).set({ mailboxId: box.id, uid: `${newId("evt").toLowerCase()}@docket`, sequence: 0, movedSequence: 0 }).where(eq(events.id, main.id)).returning()) as [EventRow];
      // Changes are numbered from nothing again, for times changed on their own too, or answers about them would look old.
      await tx.update(events).set({ uid: main.uid, sequence: 0, movedSequence: 0 }).where(eq(events.seriesId, main.id));
      await tx.delete(eventGuests).where(eq(eventGuests.eventId, main.id));
    }
    const before = hadBox ? had : [];
    const wanted = input.guests === undefined ? had.map((g) => ({ email: g.email, name: g.name })) : parseGuests(input.guests, box);
    const gone = before.filter((g) => !wanted.some((w) => w.email === g.email));
    const parts = [main, ...(await changedOnes(tx, main.id))];
    if (gone.length) {
      // With what they were told before: the new details may not be for them.
      const last = { ...(o.was ?? main), sequence: main.sequence };
      await tell(tx, s, box, last, gone, "CANCEL", [last], false);
      await tx.delete(eventGuests).where(and(eq(eventGuests.eventId, main.id), inArray(eventGuests.email, gone.map((g) => g.email))));
    }
    if (o.moved) await tx.update(eventGuests).set({ status: "asked", answeredAt: null, slots: {} }).where(eq(eventGuests.eventId, main.id));
    const fresh = wanted.filter((w) => !before.some((g) => g.email === w.email));
    if (fresh.length) await tx.insert(eventGuests).values(fresh.map((w) => ({ ...w, eventId: main.id })));
    const now = await guestsOf(tx, main.id);
    const isFresh = (g: EventGuestRow) => fresh.some((f) => f.email === g.email);
    await tell(tx, s, box, main, now.filter(isFresh), "REQUEST", parts, true);
    if (o.changed) await tell(tx, s, box, main, now.filter((g) => !isFresh(g)), "REQUEST", parts, false);
  }

  async function notifyChange(tx: Tx, s: Session, e: EventRow, before: { attendees: string[] } | null, moved: boolean, told: string[] = []) {
    for (const who of e.attendees) if (!told.includes(who) && (moved || !before?.attendees.includes(who))) await core.notify(tx, s, who, "invited", { kind: "event", id: e.id }, before && moved ? `${e.title} (new time)` : e.title);
  }

  /**
   * Keeps the files added to an event seen by the same people as the event. `was` is the event before this change.
   * One that was deleted or put in a folder since is left as it is.
   */
  async function shareFiles(tx: Tx, s: Session, e: EventRow, was: EventRow | null, added: string[] = []): Promise<void> {
    const all = [...new Set([...(was?.uploads ?? []), ...added])];
    if (!all.length) return;
    const id = e.seriesId ?? e.id;
    const texts = await tx.select({ body: events.body }).from(events).where(or(eq(events.id, id), eq(events.seriesId, id)));
    const used = all.filter((f) => texts.some((t) => t.body.includes(f)));
    await tx.update(events).set({ uploads: used }).where(eq(events.id, id));
    const loose = (ids: string[]) => and(inArray(files.id, ids), eq(files.workspaceId, s.workspaceId), isNull(files.folderId), isNull(files.channelId), isNull(files.noteId));
    let moved: { id: string }[] = [];
    if (e.ownerId) {
      // Unless another event everyone can see has it too, such as the earlier times of one that was split.
      const elsewhere = tx.select({ x: sql`1` }).from(events).where(and(eq(events.workspaceId, s.workspaceId), isNull(events.ownerId), sql`${events.uploads} @> to_jsonb(${files.id})`));
      if (was && !was.ownerId) moved = await tx.update(files).set({ ownerId: e.ownerId }).where(and(loose(all), isNull(files.ownerId), notExists(elsewhere))).returning({ id: files.id });
    } else {
      const now = used.filter((f) => !was || was.ownerId || added.includes(f));
      if (now.length) moved = await tx.update(files).set({ ownerId: null }).where(and(loose(now), eq(files.ownerId, s.user.id))).returning({ id: files.id });
    }
    for (const f of moved) await core.emit(tx, s, "files", f.id);
  }

  /**
   * Moves times that were changed or removed on their own along with their
   * repeating event. What they share with it follows it; what was changed stays.
   * Any whose time no longer exists goes.
   */
  async function carry(tx: Tx, from: EventRow, to: EventRow, ones: EventRow[], shift: (d: Date) => Date) {
    const exist = new Set(to.rule ? times(to.startsAt, to.tz, to.rule).map(iso) : []);
    const lost = ones.filter((o) => !exist.has(iso(shift(o.slot!))));
    if (lost.length) {
      await core.forget(tx, "event", lost.map((o) => o.id));
      await tx.delete(events).where(inArray(events.id, lost.map((o) => o.id)));
    }
    const kept = ones.filter((o) => !lost.includes(o));
    // Out of the way first: two of them can swap times.
    if (kept.length) await tx.update(events).set({ slot: sql`${events.slot} - interval '1000 years'` }).where(inArray(events.id, kept.map((o) => o.id)));
    for (const o of kept) {
      const slot = shift(o.slot!);
      const inPlace = iso(o.startsAt) === iso(o.slot!) && length(o) === length(from);
      const follow = <K extends "title" | "body" | "location" | "attendees">(k: K) => (JSON.stringify(o[k]) === JSON.stringify(from[k]) ? { [k]: to[k] } : {});
      await tx
        .update(events)
        .set({ seriesId: to.id, slot, tz: to.tz, uid: to.uid, ...(to.uid === from.uid ? {} : { sequence: 0, movedSequence: 0 }), ...(inPlace ? { startsAt: slot, endsAt: new Date(slot.getTime() + length(to)) } : {}), ...follow("title"), ...follow("body"), ...follow("location"), ...follow("attendees") })
        .where(eq(events.id, o.id));
    }
  }

  /**
   * How far a time moved on the clock, applied to any other time of the same event.
   * Each goes by the clock time the rule means, not the later one it has on a day
   * when the clocks skip it. `anew` is for when `to` starts a rule of its own.
   */
  function shifter(from: EventRow, slot: Date, to: Date, tz: string, anew = false) {
    const meant = new Map(from.rule ? wallTimes(from.startsAt, from.tz, from.rule).map((x) => [iso(x.at), x.wall]) : []);
    const wall = (d: Date) => meant.get(iso(d)) ?? wallClock(d.getTime(), from.tz);
    const by = wallClock(to.getTime(), tz) - (anew ? wall(slot) : wallClock(slot.getTime(), from.tz));
    return (d: Date) => new Date(fromWallClock(wall(d) + by, tz));
  }

  const same = (a: Repeat | null, b: Repeat | null) => a === b || (!!a && !!b && a.freq === b.freq && a.every === b.every && a.count === b.count && a.until === b.until);
  const next = (e: EventRow, moved: boolean) => ({ sequence: e.sequence + 1, ...(moved ? { movedSequence: e.sequence + 1 } : {}) });

  /** Every time, or an event that doesn't repeat. */
  async function changeAll(tx: Tx, s: Session, row: EventRow, slot: Date, input: EventInput, set: ReturnType<typeof clean>, had: EventGuestRow[], box: MailboxRow | null): Promise<EventRow> {
    const tz = row.allDay ? "UTC" : input.tz ? validZone(input.tz) : row.tz;
    const old = row.rule ? fromRule(row.rule, row.tz) : null;
    const repeat = input.repeat === undefined ? old : input.repeat;
    const shift = shifter(row, slot, set.startsAt, tz);
    const startsAt = row.rule && repeat ? shift(row.startsAt) : set.startsAt;
    const endsAt = new Date(startsAt.getTime() + length(set));
    // Unchanged words mean unchanged days: moving a week later moves the last day too.
    const ends = same(repeat, old) && repeat?.until ? { ...repeat, until: dayOf(shift(times(row.startsAt, row.tz, row.rule!).at(-1)!), tz) } : repeat;
    const { rule, seriesEndsAt } = ruleFor(ends, startsAt, endsAt, tz);
    const keeps = row.rule && same(repeat, old) && iso(startsAt) === iso(row.startsAt) && tz === row.tz;
    const finalRule = keeps ? row.rule : rule;
    const exist = new Set(finalRule ? times(startsAt, tz, finalRule).map(iso) : []);
    const exdates = row.exdates.map((d) => iso(shift(new Date(d)))).filter((d) => exist.has(d));
    if (finalRule && exist.size === exdates.length) throw new TeamError("invalid", "Every time of this event has been removed, so there's nothing left to change.");
    const moved = iso(startsAt) !== iso(row.startsAt) || iso(endsAt) !== iso(row.endsAt) || finalRule !== row.rule || (finalRule !== null && tz !== row.tz);
    const changed = moved || set.title !== row.title || set.body !== row.body || set.location !== row.location;
    const [now] = await tx
      .update(events)
      .set({ ...set, startsAt, endsAt, tz, rule: finalRule, seriesEndsAt, exdates, ...(changed ? next(row, moved) : {}), ...(changed && row.calendarId ? { rev: row.rev + 1 } : {}) })
      .where(eq(events.id, row.id))
      .returning();
    await carry(tx, row, now!, await changedOnes(tx, row.id), shift);
    if (set.ownerId !== row.ownerId) await tx.update(events).set({ ownerId: set.ownerId, ...(set.ownerId ? { attendees: set.attendees } : {}) }).where(eq(events.seriesId, row.id));
    const told = await core.recordText(tx, s, { kind: "event", id: row.id }, set.body);
    await notifyChange(tx, s, now!, row, moved, told);
    await invite(tx, s, now!, had, box, input, { changed, moved, was: row });
    return now!;
  }

  /** One time only. `one` is its own row if it was changed before. */
  async function changeOne(tx: Tx, s: Session, main: EventRow, slot: Date, one: EventRow | undefined, input: EventInput, set: ReturnType<typeof clean>, had: EventGuestRow[], box: MailboxRow | null): Promise<EventRow> {
    if (input.guests !== undefined) {
      const wanted = parseAddresses(input.guests.replace(/[\r\n]+/g, ","), "The guests").map((a) => a.address);
      if (wanted.length !== had.length || wanted.some((w) => !had.some((g) => g.email === w))) throw new TeamError("invalid", "Guests are invited to every time of a repeating event. To change who's invited, choose to change all of them.");
    }
    const was = one ?? at(main, slot);
    const moved = iso(set.startsAt) !== iso(was.startsAt) || iso(set.endsAt) !== iso(was.endsAt);
    const changed = moved || set.title !== was.title || set.body !== was.body || set.location !== was.location;
    if (!one && !changed && JSON.stringify([...set.attendees].sort()) === JSON.stringify([...main.attendees].sort())) return main;
    const sequence = changed ? main.sequence + 1 : main.sequence;
    if (changed) await tx.update(events).set({ sequence }).where(eq(events.id, main.id));
    const its = { ...set, sequence, ...(moved ? { movedSequence: sequence } : {}) };
    const [now] = one
      ? await tx.update(events).set(its).where(eq(events.id, one.id)).returning()
      : await tx
          .insert(events)
          .values({ id: newId("evt"), workspaceId: s.workspaceId, createdBy: main.createdBy, tz: main.tz, uid: main.uid, movedSequence: main.movedSequence, seriesId: main.id, slot, ...its })
          .returning();
    // Text it shares with the others is already linked from there.
    const told = await core.recordText(tx, s, { kind: "event", id: now!.id }, set.body === main.body ? "" : set.body);
    await notifyChange(tx, s, now!, was, moved, told);
    if (box && changed) {
      if (moved) for (const g of had) await tx.update(eventGuests).set({ slots: { ...g.slots, [iso(slot)]: { status: "asked", at: iso(new Date()) } } }).where(and(eq(eventGuests.eventId, main.id), eq(eventGuests.email, g.email)));
      await tell(tx, s, box, { ...main, sequence }, await guestsOf(tx, main.id), "REQUEST", [now!], false);
    }
    return now!;
  }

  /** Ends a repeating event just before `slot`, which isn't its first time. Returns it as it is now, with no guests told yet. */
  async function endBefore(tx: Tx, row: EventRow, slot: Date): Promise<EventRow> {
    const last = times(row.startsAt, row.tz, row.rule!, undefined, slot.getTime() - 1).at(-1)!;
    const { rule, seriesEndsAt } = ruleFor({ ...fromRule(row.rule!, row.tz), count: undefined, until: dayOf(last, row.tz) }, row.startsAt, row.endsAt, row.tz);
    const [now] = await tx
      .update(events)
      .set({ rule, seriesEndsAt, exdates: row.exdates.filter((d) => d < iso(slot)), sequence: row.sequence + 1 })
      .where(eq(events.id, row.id))
      .returning();
    return now!;
  }

  /** This time and every later one: the old event stops, and a new one carries on. */
  async function changeFollowing(tx: Tx, s: Session, row: EventRow, slot: Date, input: EventInput, set: ReturnType<typeof clean>, had: EventGuestRow[], box: MailboxRow | null): Promise<EventRow> {
    const tz = input.tz ? validZone(input.tz) : row.tz;
    const old = fromRule(row.rule!, row.tz);
    const all = times(row.startsAt, row.tz, row.rule!);
    const left = all.filter((d) => d >= slot);
    const shift = shifter(row, slot, set.startsAt, tz, true);
    let repeat = input.repeat === undefined ? old : input.repeat;
    if (same(repeat, old)) repeat = old.count ? { ...old, count: left.length } : { ...old, until: dayOf(shift(left.at(-1)!), tz) };
    const plan = ruleFor(repeat, set.startsAt, set.endsAt, tz);
    const ones = (await changedOnes(tx, row.id)).filter((o) => o.slot! >= slot);
    const stopped = await endBefore(tx, row, slot);
    const exist = new Set(plan.rule ? times(set.startsAt, tz, plan.rule).map(iso) : []);
    const id = newId("evt");
    const [made] = await tx
      .insert(events)
      .values({
        id,
        workspaceId: s.workspaceId,
        createdBy: row.createdBy,
        ...set,
        tz,
        ...plan,
        uid: `${id.toLowerCase()}@docket`,
        mailboxId: row.mailboxId,
        exdates: row.exdates.filter((d) => d >= iso(slot)).map((d) => iso(shift(new Date(d)))).filter((d) => exist.has(d)),
      })
      .returning();
    await carry(tx, row, made!, ones, shift);
    const told = await core.recordText(tx, s, { kind: "event", id }, set.body);
    await notifyChange(tx, s, made!, row, iso(set.startsAt) !== iso(slot) || length(set) !== length(row), told);
    if (box) {
      await tell(tx, s, box, stopped, had, "REQUEST", [stopped, ...(await changedOnes(tx, row.id))], false);
      const wanted = input.guests === undefined ? had.map((g) => ({ email: g.email, name: g.name })) : parseGuests(input.guests, box);
      if (wanted.length) {
        await tx.insert(eventGuests).values(wanted.map((w) => ({ ...w, eventId: id })));
        await tell(tx, s, box, made!, await guestsOf(tx, id), "REQUEST", [made!, ...(await changedOnes(tx, id))], true);
      }
    } else await invite(tx, s, made!, had.map((g) => ({ ...g, eventId: id })), null, input, { changed: true, moved: true });
    return made!;
  }

  /** Records what guests' calendars send back. */
  mail.onAnswer(async (tx, box, from, file, sentAt) => {
    let known = false;
    for (const a of readAnswers(file)) {
      // Only the guest speaks for the guest. (Anyone can forge a sender; the platform trusts mail as far as the mail server did.)
      if (a.attendee !== from) continue;
      const [main] = await tx.select().from(events).where(and(eq(events.uid, a.uid), eq(events.workspaceId, box.workspaceId), eq(events.mailboxId, box.id), isNull(events.seriesId))).for("update");
      const [g] = main ? await tx.select().from(eventGuests).where(and(eq(eventGuests.eventId, main.id), eq(eventGuests.email, a.attendee))) : [];
      if (!main || !g) continue;
      known = true;
      const now = new Date();
      const answeredAt = new Date(Math.min((a.at ?? sentAt).getTime(), now.getTime()));
      const mineOnly = and(eq(eventGuests.eventId, main.id), eq(eventGuests.email, g.email));
      const ones = main.rule ? await changedOnes(tx, main.id) : [];
      const slot = main.rule && a.slot ? a.slot(main.tz) : null;
      let about = main;
      if (slot) {
        if (Number.isNaN(slot.getTime()) || !slots(main, slot, slot).length) continue;
        const one = ones.find((o) => iso(o.slot!) === iso(slot));
        const before = g.slots[iso(slot)];
        if (a.sequence < Math.max(main.movedSequence, one?.movedSequence ?? 0) || (before && before.status !== "asked" && answeredAt < new Date(before.at))) continue;
        // Kept even if it says the same again, so an older answer that arrives late can't replace it.
        await tx.update(eventGuests).set({ slots: { ...g.slots, [iso(slot)]: { status: a.status, at: iso(answeredAt) } } }).where(mineOnly);
        if ((before?.status ?? g.status) === a.status) continue;
        about = one ?? main;
      } else {
        if (a.sequence < main.movedSequence || (g.answeredAt && answeredAt < g.answeredAt)) continue;
        // Times that moved on their own were asked about again. This answers those it's recent enough for.
        const kept = Object.fromEntries(Object.entries(g.slots).filter(([k, v]) => v.status !== "asked" || a.sequence < (ones.find((o) => iso(o.slot!) === k)?.movedSequence ?? 0)));
        await tx.update(eventGuests).set({ status: a.status, answeredAt, slots: kept }).where(mineOnly);
        if (g.status === a.status) {
          if (Object.keys(kept).length !== Object.keys(g.slots).length) await core.emit(tx, { workspaceId: box.workspaceId }, "events", main.id);
          continue;
        }
      }
      const system = { workspaceId: box.workspaceId };
      await core.notify(tx, system, main.createdBy, "answered", { kind: "event", id: about.id }, `${g.name || g.email} ${ANSWERS[a.status]}: ${about.title}`);
      await core.emit(tx, system, "events", main.id);
    }
    return known;
  });

  /** Everything that `which` picks out overlapping `[from, to)`, each time of a repeating event on its own. */
  async function spread(tx: Tx, which: SQL | undefined, from: Date, to: Date, most?: number): Promise<EventItem[]> {
    const plainOnes = tx.select().from(events).where(and(which, isNull(events.rule), lt(events.startsAt, to), gt(events.endsAt, from))).orderBy(asc(events.startsAt));
    const plain = await (most ? plainOnes.limit(most) : plainOnes);
    const repeatingOnes = tx.select().from(events).where(and(which, isNotNull(events.rule), lt(events.startsAt, to), gt(events.seriesEndsAt, from)));
    const repeating = await (most ? repeatingOnes.limit(most) : repeatingOnes);
    const ones = repeating.length ? await tx.select({ id: events.seriesId, slot: events.slot }).from(events).where(inArray(events.seriesId, repeating.map((e) => e.id))) : [];
    const own = new Set(ones.map((o) => `${o.id} ${iso(o.slot!)}`));
    const repeated = repeating.flatMap((e) =>
      slots(e, new Date(from.getTime() - length(e) + 1), new Date(to.getTime() - 1))
        .filter((d) => !own.has(`${e.id} ${iso(d)}`))
        .map((d) => at(e, d)),
    );
    return [...plain.map(whole), ...repeated];
  }

  async function make(tx: Tx, s: Session, input: EventInput, /** Tells nobody here: whoever asks does that. */ quiet = false): Promise<EventRow> {
    const set = clean(s, input);
    const tz = validZone(input.tz);
    const calendarId = input.calendarId ?? null;
    mustFit({ calendarId, ownerId: set.ownerId, allDay: false }, input);
    const id = newId("evt");
    if (calendarId && (await holdCalendar(tx, calendarId, s))?.ownerId !== s.user.id) throw new TeamError("not_found", "That calendar isn't connected.");
    const [row] = await tx.insert(events).values({ id, workspaceId: s.workspaceId, createdBy: s.user.id, tz, uid: `${id.toLowerCase()}@docket`, ...(calendarId ? { calendarId, rev: 1 } : {}), ...set, ...ruleFor(input.repeat ?? null, set.startsAt, set.endsAt, tz) }).returning();
    const told = await core.recordText(tx, s, { kind: "event", id }, set.body);
    await shareFiles(tx, s, row!, null, input.uploads);
    if (!quiet) await notifyChange(tx, s, row!, null, true, told);
    await invite(tx, s, row!, [], null, input, { changed: false, moved: false });
    await core.emit(tx, s, "events", id, hears(row!));
    return row!;
  }

  /** For the booking pages, which work for people without a session. Never hands out what an event is. */
  const desk = {
    /**
     * When each of these people is taken: events they're in, events only they can see, and
     * everything in their connected calendars. An all-day event takes the whole day by `zoneOf` their clock.
     */
    async busy(tx: Tx, workspaceId: string, people: string[], from: Date, to: Date, zoneOf: (id: string) => string): Promise<Map<string, Busy[]>> {
      const out = new Map(people.map((p) => [p, [] as Busy[]]));
      for (const who of people) {
        const theirs = tx.select({ id: calendars.id }).from(calendars).where(eq(calendars.ownerId, who));
        const which = and(eq(events.workspaceId, workspaceId), or(eq(events.ownerId, who), sql`${events.attendees} @> ${JSON.stringify([who])}::jsonb`, inArray(events.calendarId, theirs)));
        // A repeating event someone was added to, or taken off, for one time: that time has its own row, and `spread` leaves it out of the rest.
        for (const e of await spread(tx, which, new Date(from.getTime() - DAY), new Date(to.getTime() + DAY))) {
          // What their own calendar says is free, or was declined there. Others in it may still be going.
          if (e.remote?.free && e.createdBy === who) continue;
          out.get(who)!.push(e.allDay ? { start: fromWallClock(e.startsAt.getTime(), zoneOf(who)), end: fromWallClock(e.endsAt.getTime(), zoneOf(who)) } : { start: e.startsAt.getTime(), end: e.endsAt.getTime() });
        }
      }
      return out;
    },
    make,
    sendingBox,
  };

  const service = {
    /** Everything overlapping `[from, to)`, each time of a repeating event on its own. */
    async between(session: Session | null, from: Date, to: Date): Promise<EventItem[]> {
      const s = core.allow(session, "viewer");
      return (await spread(db, visible(s), from, to, 1000)).map((e) => redact(s, e)).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    },

    /** An event. For a repeating one, the time that starts at `when`, or the next one. */
    async get(session: Session | null, id: string, when?: Date) {
      const s = core.allow(session, "viewer");
      const [row] = await db.select().from(events).where(mine(s, id));
      if (!row) throw notFound();
      const [main] = row.seriesId ? await db.select().from(events).where(eq(events.id, row.seriesId)) : [row];
      let event = whole(row);
      if (row.rule) {
        const all = slots(row);
        const slot = when ? slotOf(row, when) : (all.find((d) => d.getTime() + length(row) > Date.now()) ?? all.at(-1) ?? row.startsAt);
        // It may have been changed on its own since the link was made.
        const one = (await changedOnes(db, id)).find((o) => iso(o.slot!) === iso(slot));
        event = one ? whole(one) : at(row, slot);
      }
      const guests = await guestsOf(db, main!.id);
      const threads = guests.flatMap((g) => g.threadId ?? []);
      const sent = threads.length ? await db.selectDistinctOn([mailMessages.threadId], { threadId: mailMessages.threadId, state: mailMessages.state, error: mailMessages.error }).from(mailMessages).where(and(inArray(mailMessages.threadId, threads), ne(mailMessages.state, "received"))).orderBy(mailMessages.threadId, desc(mailMessages.sentAt)) : [];
      const visible = await core.resolve(s, threads.map((t) => ({ kind: "thread", id: t })));
      const [cal] = main!.calendarId ? await db.select().from(calendars).where(eq(calendars.id, main!.calendarId)) : [];
      const own = cal?.ownerId === s.user.id;
      const calendar: EventCalendar | null = cal
        ? { name: PROVIDER_NAME[cal.provider], owner: core.nameOf(s, cal.ownerId)!, mine: own, address: own ? cal.address : null, url: own ? (row.remote?.url ?? null) : null, locked: !!row.remote?.locked, keepBody: !!row.remote?.keepBody, waiting: row.rev !== row.syncedRev, problem: own ? row.syncError : null }
        : null;
      let box: MailboxRow | null = null;
      if (main!.mailboxId && guests.length) box = await mail.mustSeeBox(db, s, main!.mailboxId).catch(() => null);
      return {
        event: redact(s, event),
        /** The repeating event it's a time of, or is itself. */
        series: main!.rule ? { id: main!.id, tz: main!.tz, repeat: fromRule(main!.rule, main!.tz), text: describeRule(main!.rule, main!.startsAt, main!.tz) } : null,
        guests: guests.map((g): GuestView => ({ email: g.email, name: g.name, status: (event.at && g.slots[iso(event.at)]?.status) || g.status, problem: sent.find((m) => m.threadId === g.threadId && m.state === "failed")?.error ?? null, threadId: g.threadId && visible.has(`thread:${g.threadId}`) ? g.threadId : null })),
        /** Where invitations come from, for people who use that mailbox. */
        mailbox: box ? { id: box.id, address: box.address } : null,
        /** Guests can only be told about changes by someone who uses the mailbox. */
        locked: guests.length > 0 && main!.mailboxId !== null && !box,
        calendar,
        linked: await core.linked(s, { kind: "event", id: event.id }),
      };
    },

    async create(session: Session | null, input: EventInput): Promise<EventRow> {
      const s = core.allow(session, "editor");
      return db.transaction((tx) => make(tx, s, input));
    },

    /** Changes an event. Returns what to show next: for "following" that's a new event. */
    async update(session: Session | null, id: string, input: EventInput, which: Which = {}): Promise<{ id: string; at: Date | null }> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const { main, row } = await open(tx, s, id);
        const set = clean(s, input, main);
        const had = await guestsOf(tx, main.id);
        mustFit({ ...main, ownerId: set.ownerId }, input, had);
        mustBeAllowed(row, set);
        if (set.ownerId !== main.ownerId && (row.seriesId || (main.rule && (which.scope ?? "all") !== "all"))) throw new TeamError("invalid", "Every time of a repeating event is seen by the same people. To change who sees it, choose to change all of them.");
        const box = await boxFor(tx, s, main, had);
        let now: EventRow;
        let to: Date | null = null;
        if (row.seriesId) now = await changeOne(tx, s, main, row.slot!, row, input, set, had, box);
        else {
          const slot = main.rule ? slotOf(main, which.at) : main.startsAt;
          const scope = main.rule ? (which.scope ?? "all") : "all";
          const one = scope === "this" ? (await changedOnes(tx, id)).find((o) => iso(o.slot!) === iso(slot)) : undefined;
          if (scope === "this") now = await changeOne(tx, s, main, slot, one, input, set, had, box);
          else if (scope === "following" && slot > slots(main)[0]!) now = await changeFollowing(tx, s, main, slot, input, set, had, box);
          else now = await changeAll(tx, s, main, slot, input, set, had, box);
          if (now.rule) to = slots(now, set.startsAt, set.startsAt)[0] ?? null;
        }
        await shareFiles(tx, s, now, main, input.uploads);
        await core.emit(tx, s, "events", now.id, main.ownerId && now.ownerId ? [now.ownerId] : undefined);
        return { id: now.id, at: to };
      });
    },

    /** Deletes an event, or some of its times, and tells its guests. */
    async remove(session: Session | null, id: string, which: Which = {}): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const { main, row } = await open(tx, s, id);
        if (main.createdBy !== s.user.id) core.allow(s, "admin");
        if (main.remote?.locked) throw new TeamError("invalid", "This event can only be deleted in the calendar it came from.");
        const had = await guestsOf(tx, main.id);
        // An admin can always clear up, even when only the mailbox's owner could tell the guests.
        const box = await boxFor(tx, s, main, had).catch((e: unknown) => {
          core.allow(s, "admin");
          if (e instanceof TeamError) return null;
          throw e;
        });
        const ones = await changedOnes(tx, main.id);
        const slot = row.seriesId ? row.slot! : main.rule ? slotOf(main, which.at) : null;
        let scope = row.seriesId ? "this" : slot ? (which.scope ?? "all") : "all";
        if (scope === "following" && slot! <= slots(main)[0]!) scope = "all";
        if (scope === "this" && slots(main).length === 1) scope = "all";

        if (scope === "all") {
          const last = { ...main, sequence: main.sequence + 1 };
          if (box) await tell(tx, s, box, last, had, "CANCEL", [last], false);
          await core.forget(tx, "event", [main.id, ...ones.map((o) => o.id)]);
          await tx.delete(events).where(eq(events.id, main.id));
          // Recorded even if it wasn't sent yet: it may be on its way.
          if (main.calendarId) await tx.insert(calendarDeletions).values({ eventId: main.id, calendarId: main.calendarId, externalId: main.externalId });
        } else if (scope === "this") {
          const one = ones.find((o) => iso(o.slot!) === iso(slot!));
          const sequence = main.sequence + 1;
          await tx.update(events).set({ exdates: [...main.exdates, iso(slot!)], sequence }).where(eq(events.id, main.id));
          if (box) await tell(tx, s, box, { ...main, sequence }, had, "CANCEL", [{ ...(one ?? at(main, slot!)), slot, rule: null, exdates: [] }], false);
          if (one) {
            await core.forget(tx, "event", [one.id]);
            await tx.delete(events).where(eq(events.id, one.id));
          }
        } else {
          const stopped = await endBefore(tx, main, slot!);
          const gone = ones.filter((o) => o.slot! >= slot!).map((o) => o.id);
          if (gone.length) {
            await core.forget(tx, "event", gone);
            await tx.delete(events).where(inArray(events.id, gone));
          }
          if (box) await tell(tx, s, box, stopped, had, "REQUEST", [stopped, ...ones.filter((o) => o.slot! < slot!)], false);
        }
        await core.emit(tx, s, "events", main.id, hears(main));
      });
    },
  };
  return { service, desk };
}
export type BookingDesk = ReturnType<typeof createEvents>["desk"];
