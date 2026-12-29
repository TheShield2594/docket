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
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, ne, notExists, notInArray, or, sql, type SQL } from "drizzle-orm";
import type { Busy } from "../booking";
import { DEFAULT_REMINDER, isAnswer, meetingLink, MOST_REMINDERS, REMINDERS, type Answer, type CalendarColour, type EventTemplate } from "../calendar";
import { LIMITS, type EntityRef } from "../model";
import { describeRule, firstTime, fromRule, monthlyShift, repeatProblem, rezone, times, toRule, wallTimes, weekdayOf, type Repeat } from "../repeat";
import { outsideText } from "../text/index";
import { DAY, dayOf, fromWallClock, localInput, timeOnly, validZone, wallClock } from "../time";
import { like, optional, required, TeamError, type Core, type Tx } from "./core";
import { bookings, calendarDeletions, calendarPrefs, calendars, eventAnswers, eventGuests, eventReminders, events, eventTemplates, files, noticeSettings, remindersGiven, teamCalendars, type EventAnswerRow, mailboxes, mailMessages, type CalendarRow, type EventGuestRow, type EventRow, type EventTemplateRow, type GuestStatus, type MailboxRow } from "./db/schema";
import { PROVIDER_NAME } from "./calendars/index";
import { readAnswers, writeInvitation, type IcsEvent, type IcsMethod } from "./ics";
import { parseAddresses, type Invitations } from "./mail/index";
import { closedOnes, holdTeamCalendar, keepOnly, openTo, peopleIn } from "./team-calendars";

export interface EventInput {
  title: string;
  body?: string | undefined;
  location?: string | undefined;
  startsAt: Date;
  endsAt: Date;
  /** From midnight to midnight UTC, whatever anyone's zone. Leave out to keep it as it is. */
  allDay?: boolean | undefined;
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
  /** The team calendar it's in, or null for none. Leave out to keep it as it is. */
  teamCalendarId?: string | null | undefined;
  category?: string | undefined;
  /** For a new event at a time: puts a link to its call in the place, or in the details if there is a place. */
  callLink?: boolean | undefined;
}
/** Which times of a repeating event a change is for. */
export type EventScope = "this" | "following" | "all";
/** What an event should become, given what it is. */
export type Revision = (now: EventRow, guests: EventGuestRow[]) => EventInput;

export interface Which {
  scope?: EventScope | undefined;
  /** The time it's about: when it starts, or was going to. */
  at?: Date | undefined;
}
/** An event, or one time of a repeating one with its own start and end. */
export interface EventItem extends EventRow {
  at: Date | null;
  href: string;
  /** What this person said about coming, if they're asked. */
  answer?: GuestStatus | null | undefined;
  /** Of this person's own connected calendar, or the team calendar it's in. */
  colour?: CalendarColour | undefined;
  /** Whether people outside are invited, who'd be told of a change. */
  outside?: boolean | undefined;
  /** The team calendar it's in. */
  teamCalendar?: string | undefined;
  /** Whether that calendar isn't for everyone. */
  closed?: boolean | undefined;
}
export interface PersonView {
  id: string;
  name: string;
  status: GuestStatus;
}
/** How someone uses the calendar. */
export interface CalendarSettings {
  remind: number | null;
  remindSynced: boolean;
  shareBusy: boolean;
  /** Whether events they make start out with a link to a call. */
  callLinks: boolean;
  /** Empty until it's first saved. */
  tz: string;
}
/** A session that does what a booking's guest asked for, so mails say so. */
export type ForGuest = Session & { forGuest?: true };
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
  /** It repeats there, so every time can be changed at once. */
  repeats: boolean;
  /** Its owner's answer to whoever invited them there, and everyone else who's invited. For its owner only. */
  answer: GuestStatus | null;
  guests: { email: string; name: string; status: GuestStatus }[];
  /** A change made here hasn't got there yet. */
  waiting: boolean;
  problem: string | null;
}

const MAX_GUESTS = 100;
const ANSWERS: Record<GuestStatus, string> = { asked: "hasn't answered", accepted: "accepted", tentative: "might come", declined: "declined" };
const iso = (d: Date) => d.toISOString();

export function createEvents(core: Core, mail: Invitations, /** Where this platform is, for links in mail. */ baseUrl?: string | undefined, /** Whether every event has a call to join. */ hasCalls = false) {
  const { db } = core;
  const linksCalls = hasCalls && !!baseUrl;
  const notFound = () => new TeamError("not_found", "That event doesn't exist, or it's in another workspace.");
  /** Everyone's events, those of team calendars this person is in, and their own private ones. Not even an admin sees another person's. */
  const visible = (s: Session) => and(eq(events.workspaceId, s.workspaceId), or(isNull(events.ownerId), eq(events.ownerId, s.user.id)), openTo(db, s, events.teamCalendarId));
  const mine = (s: Session, id: string) => and(eq(events.id, id), visible(s));
  async function refs(tx: Tx, rows: EventRow[]): Promise<EntityRef[]> {
    const closed = await closedOnes(tx, rows.map((e) => e.teamCalendarId));
    return rows.map((e) => ({ kind: "event", id: e.id, title: e.title, detail: e.rule ? "repeats" : dayOf(e.startsAt, e.tz), isPrivate: e.ownerId !== null || closed.has(e.teamCalendarId ?? ""), href: `/calendar/${e.id}`, ...(!e.allDay && (hasCalls || meetingLink(e)) ? { join: `/calendar/${e.id}/join` } : {}) }));
  }

  core.register({
    kind: "event",
    resolve: async (tx, s, ids) => refs(tx, await tx.select().from(events).where(and(visible(s), inArray(events.id, ids)))),
    async read(tx, s, id) {
      const [e] = await tx.select().from(events).where(mine(s, id));
      if (!e) return null;
      const who = e.attendees.map((a) => core.nameOf(s, a)).join(", ");
      return { text: [e.title, `When: ${e.startsAt.toISOString()} to ${e.endsAt.toISOString()}${e.rule ? ", and repeats" : ""}`, ...(e.location ? [`Where: ${e.location}`] : []), ...(who ? [`Who: ${who}`] : []), "", outsideText(e.body)].join("\n").trim() };
    },
    // A time changed on its own is only worth finding separately if it's called something else.
    search: async (s, q, limit) =>
      refs(
        db,
        await db
          .select()
          .from(events)
          .where(and(visible(s), ilike(events.title, like(q)), or(isNull(events.seriesId), sql`${events.title} <> (SELECT m.title FROM team_events m WHERE m.id = ${events.seriesId})`)))
          .orderBy(desc(events.startsAt))
          .limit(limit),
      ),
  });

  /** Who may know that something about an event changed. Undefined is everyone. */
  const hears = async (tx: Tx, e: Pick<EventRow, "ownerId" | "teamCalendarId">): Promise<string[] | undefined> => (e.ownerId ? [e.ownerId] : e.teamCalendarId ? peopleIn(tx, e.teamCalendarId) : undefined);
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
    return { title, body: optional(input.body, "The description", LIMITS.body), location: optional(input.location, "The place", LIMITS.title), startsAt: input.startsAt, endsAt: input.endsAt, allDay: input.allDay ?? was?.allDay ?? false, attendees, ownerId: isPrivate ? s.user.id : null, teamCalendarId: isPrivate ? null : input.teamCalendarId === undefined ? (was?.teamCalendarId ?? null) : input.teamCalendarId || null, category: input.category === undefined ? (was?.category ?? "") : optional(input.category, "The category", 40) };
  }

  /** Checks the team calendar an event is for: this person has to be in it, and so does everyone who's asked, or they couldn't see the event. */
  async function fitCalendar(tx: Tx, s: Session, set: ReturnType<typeof clean>, was?: EventRow): Promise<void> {
    if (was && set.teamCalendarId !== was.teamCalendarId && was.createdBy !== s.user.id) throw new TeamError("invalid", "Only the person who made this event can change who sees it.");
    if (!set.teamCalendarId) return;
    const c = await holdTeamCalendar(tx, s, set.teamCalendarId);
    const out = c.everyone ? [] : set.attendees.filter((a) => !c.members.includes(a)).map((a) => core.nameOf(s, a));
    if (out.length) throw new TeamError("invalid", `${new Intl.ListFormat("en-GB").format(out.map((n) => n ?? "someone who left"))} ${out.length === 1 ? "isn't" : "aren't"} in the calendar “${c.name}”, so they couldn't see this event. Add them to it, or take them off.`);
  }

  /** The rule to store, and when the last time ends. Refuses one that makes no sense. */
  function ruleFor(repeat: Repeat | null, startsAt: Date, endsAt: Date, tz: string) {
    if (!repeat) return { rule: null, seriesEndsAt: null };
    const problem = repeatProblem(startsAt, tz, repeat);
    if (problem) throw new TeamError("invalid", problem);
    const rule = toRule(repeat, tz, startsAt);
    return { rule, seriesEndsAt: new Date(times(startsAt, tz, rule).at(-1)!.getTime() + (endsAt.getTime() - startsAt.getTime())) };
  }

  /**
   * What's meant by a repeat for an event that starts then. One that starts between the days it repeats on
   * starts on the first of them instead. `was` is the weekday it had: naming just that one changes nothing.
   */
  function settle<T extends { startsAt: Date; endsAt: Date }>(repeat: Repeat | null, set: T, tz: string, was?: number): { repeat: Repeat | null; set: T } {
    if (!repeat?.days) return { repeat, set };
    const { days, ...rest } = repeat;
    if (repeat.freq === "weekly" && days.length === 1 && days[0] === (was ?? weekdayOf(set.startsAt, tz))) return { repeat: rest, set };
    const startsAt = firstTime(set.startsAt, tz, repeat);
    return { repeat: { ...rest, days: [...days].sort((a, b) => a - b) }, set: { ...set, startsAt, endsAt: new Date(startsAt.getTime() + length(set)) } };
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
  async function open(tx: Tx, s: Session, id: string, /** The team calendar it may go to. */ into?: string | null) {
    const [found] = await tx.select({ teamCalendarId: events.teamCalendarId, seriesId: events.seriesId, mailboxId: events.mailboxId, calendarId: events.calendarId }).from(events).where(mine(s, id));
    if (!found) throw notFound();
    // The calendar before the event, as disconnecting it does.
    const calendar = found.calendarId ? await holdCalendar(tx, found.calendarId, s) : undefined;
    // The same goes for team calendars: changing who is in one goes on to its events. In one order, so two moves can't wait for each other.
    const teams = [...new Set([found.teamCalendarId, into].flatMap((c) => c || []))].sort();
    if (teams.length) await tx.select({ id: teamCalendars.id }).from(teamCalendars).where(inArray(teamCalendars.id, teams)).orderBy(teamCalendars.id).for("share");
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
  function mustFit(e: { calendarId: string | null; ownerId: string | null; teamCalendarId: string | null; allDay: boolean }, input: EventInput, had: EventGuestRow[] = []) {
    if (!noGuests(input, had)) {
      if (e.calendarId) throw new TeamError("invalid", "Guests can't be invited from here to an event in a connected calendar. Invite them in that calendar.");
      if (e.ownerId) throw new TeamError("invalid", "An event only you can see can't have guests. Let everyone see it, or take the guests off.");
      if (e.allDay) throw new TeamError("invalid", "Guests can't be invited to an all-day event yet.");
    }
    if (e.teamCalendarId && e.calendarId) throw new TeamError("invalid", "An event in a connected calendar can't be in a team calendar too.");
    if (input.repeat && e.calendarId) throw new TeamError("invalid", "An event in a connected calendar can't be made to repeat from here. Make it repeat in that calendar.");
    if (e.allDay && [input.startsAt, input.endsAt].some((d) => d.getTime() % DAY !== 0)) throw new TeamError("invalid", "An all-day event starts and ends at midnight.");
  }

  /** What the calendar it came from doesn't let anyone change from here. */
  function mustBeAllowed(e: EventRow, set: ReturnType<typeof clean>) {
    const same = (a: string, b: string) => a.replace(/\r\n/g, "\n") === b.replace(/\r\n/g, "\n");
    if (e.remote?.locked && (set.title !== e.title || !same(set.body, e.body) || set.location !== e.location || iso(set.startsAt) !== iso(e.startsAt) || iso(set.endsAt) !== iso(e.endsAt) || set.allDay !== e.allDay)) throw new TeamError("invalid", "This event can only be changed in the calendar it came from.");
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
    // Guests have no setting, so they get a 12-hour clock.
    const say = (d: Date) => `${new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: main.tz }).format(d)} at ${timeOnly(d, main.tz, "12")}`;
    const what = method === "CANCEL" ? "Cancelled" : isNew ? "Invitation" : "Changed";
    const organiser = { name: box.ownerId ? s.user.name : box.name, address: box.address };
    const asked = (s as ForGuest).forGuest;
    const [booked] = method === "CANCEL" || !baseUrl ? [] : await tx.select({ email: bookings.email, token: bookings.token }).from(bookings).where(eq(bookings.eventId, main.id));
    const text = [
      method === "CANCEL" ? (asked ? "This event is cancelled, as you asked." : `${s.user.name} cancelled this event.`) : asked && !isNew ? "This event has moved, as you asked." : isNew ? `${s.user.name} invites you to an event.` : `${s.user.name} changed this event.`,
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
      // Only whoever booked it can move or cancel it, not others invited since.
      const link = booked?.token && booked.email === g.email ? `\n\nTo change the time or cancel: ${new URL(`/book/change/${booked.token}`, baseUrl).toString()}` : "";
      const sent = await mail.queue(tx, s, box, { to: [to], subject: `${what}: ${first.title}`, text: text + link, threadId: g.threadId, calendar: { method, ics } });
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
    const to = { ownerId: e.ownerId, teamCalendarId: e.teamCalendarId };
    const moves = !was || was.ownerId !== to.ownerId || was.teamCalendarId !== to.teamCalendarId;
    const moved: { id: string }[] = [];
    if (was && moves && !was.ownerId) {
      // They were seen by everyone, or by a team calendar's people. Unless another event those can see has it too, such as the earlier times of one that was split.
      const [file, event] = was.teamCalendarId ? [eq(files.teamCalendarId, was.teamCalendarId), eq(events.teamCalendarId, was.teamCalendarId)] : [isNull(files.teamCalendarId), isNull(events.teamCalendarId)];
      const elsewhere = tx.select({ x: sql`1` }).from(events).where(and(eq(events.workspaceId, s.workspaceId), isNull(events.ownerId), event, sql`${events.uploads} @> to_jsonb(${files.id})`));
      moved.push(...(await tx.update(files).set(to).where(and(loose(all), isNull(files.ownerId), file, notExists(elsewhere))).returning({ id: files.id })));
    }
    if (!to.ownerId) {
      const now = used.filter((f) => !was || was.ownerId || added.includes(f));
      if (now.length) moved.push(...(await tx.update(files).set(to).where(and(loose(now), eq(files.ownerId, s.user.id))).returning({ id: files.id })));
    }
    if (was?.teamCalendarId && moves && !to.ownerId && used.length) {
      // What stayed for the other event's people has one place to be seen from, and can't be in both.
      const [stays] = await tx.select({ name: files.name }).from(files).where(and(loose(used), eq(files.teamCalendarId, was.teamCalendarId))).limit(1);
      const there = stays && (await peopleIn(tx, was.teamCalendarId));
      const here = there && to.teamCalendarId ? await peopleIn(tx, to.teamCalendarId) : undefined;
      if (stays && there && (!here || here.some((p) => !there.includes(p)))) throw new TeamError("invalid", `“${stays.name}” is in another event in the same calendar too, so people outside it couldn't open the file here. Take it out of one of the two events first.`);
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
      const follow = <K extends "title" | "body" | "location" | "attendees" | "category">(k: K) => (JSON.stringify(o[k]) === JSON.stringify(from[k]) ? { [k]: to[k] } : {});
      await tx
        .update(events)
        .set({ seriesId: to.id, slot, tz: to.tz, uid: to.uid, ...(to.uid === from.uid ? {} : { sequence: 0, movedSequence: 0 }), ...(inPlace ? { startsAt: slot, endsAt: new Date(slot.getTime() + length(to)) } : {}), ...follow("title"), ...follow("body"), ...follow("location"), ...follow("attendees"), ...follow("category") })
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

  // ---- What people here answer

  const mainOf = (e: EventRow) => e.seriesId ?? e.id;
  /** What someone here said about an event, or about one time of it. Whoever made it is coming unless they say otherwise. */
  function answerOf(a: EventAnswerRow | undefined, e: EventItem, who: string): GuestStatus {
    return (e.at && a?.slots[iso(e.at)]) || a?.status || (e.createdBy === who ? "accepted" : "asked");
  }
  /** An event that moves is asked about again. */
  async function askAgain(tx: Tx, main: EventRow, slot?: Date) {
    if (!slot) return void (await tx.delete(eventAnswers).where(eq(eventAnswers.eventId, main.id)));
    const say = (status: GuestStatus) => ({ slots: sql`${eventAnswers.slots} || ${JSON.stringify({ [iso(slot)]: status })}::jsonb` });
    await tx.update(eventAnswers).set(say("asked")).where(and(eq(eventAnswers.eventId, main.id), ne(eventAnswers.userId, main.createdBy)));
    await tx.update(eventAnswers).set(say("accepted")).where(and(eq(eventAnswers.eventId, main.id), eq(eventAnswers.userId, main.createdBy)));
  }

  const same = (a: Repeat | null, b: Repeat | null) => a === b || (!!a && !!b && a.freq === b.freq && a.every === b.every && a.count === b.count && a.until === b.until && a.on === b.on && String(a.days) === String(b.days));
  /** The days it repeats on turn with it: an event on Tuesdays and Thursdays that moves a day later is on Wednesdays and Fridays. */
  function turn(repeat: Repeat | null, old: Repeat | null, slot: Date, slotTz: string, to: Date, tz: string): Repeat | null {
    if (!repeat?.days || !same(repeat, old)) return repeat;
    const by = weekdayOf(to, tz) - weekdayOf(slot, slotTz) + 7;
    return { ...repeat, days: repeat.days.map((d) => (d + by) % 7).sort((a, b) => a - b) };
  }
  const next = (e: EventRow, moved: boolean) => ({ sequence: e.sequence + 1, ...(moved ? { movedSequence: e.sequence + 1 } : {}) });

  /** Every time, or an event that doesn't repeat. */
  async function changeAll(tx: Tx, s: Session, row: EventRow, slot: Date, input: EventInput, set: ReturnType<typeof clean>, had: EventGuestRow[], box: MailboxRow | null): Promise<EventRow> {
    const tz = set.allDay ? "UTC" : input.tz ? validZone(input.tz) : row.tz;
    const old = row.rule ? fromRule(row.rule, row.tz) : null;
    const asked = settle(input.repeat === undefined ? old : input.repeat, set, tz, old ? weekdayOf(slot, row.tz) : undefined);
    const repeat = turn(asked.repeat, old, slot, row.tz, set.startsAt, tz);
    const shift = repeat?.on ? monthlyShift(slot, row.tz, set.startsAt, tz, repeat.on) : shifter(row, slot, set.startsAt, tz);
    const first = row.rule && repeat ? shift(row.startsAt) : asked.set.startsAt;
    const startsAt = repeat ? firstTime(first, tz, repeat) : first;
    const endsAt = new Date(startsAt.getTime() + length(set));
    // Unchanged words mean unchanged days: moving a week later moves the last day too.
    const ends = same(asked.repeat, old) && repeat?.until ? { ...repeat, until: dayOf(shift(times(row.startsAt, row.tz, row.rule!).at(-1)!), tz) } : repeat;
    const { rule, seriesEndsAt } = ruleFor(ends, startsAt, endsAt, tz);
    const keeps = row.rule && same(asked.repeat, old) && iso(startsAt) === iso(row.startsAt) && tz === row.tz;
    const finalRule = keeps ? row.rule : rule;
    const exist = new Set(finalRule ? times(startsAt, tz, finalRule).map(iso) : []);
    const exdates = row.exdates.map((d) => iso(shift(new Date(d)))).filter((d) => exist.has(d));
    if (finalRule && exist.size === exdates.length) throw new TeamError("invalid", "Every time of this event has been removed, so there's nothing left to change.");
    const moved = iso(startsAt) !== iso(row.startsAt) || iso(endsAt) !== iso(row.endsAt) || set.allDay !== row.allDay || finalRule !== row.rule || (finalRule !== null && tz !== row.tz);
    const changed = moved || set.title !== row.title || set.body !== row.body || set.location !== row.location;
    const [now] = await tx
      .update(events)
      .set({ ...set, startsAt, endsAt, tz, rule: finalRule, seriesEndsAt, exdates, ...(changed ? next(row, moved) : {}), ...(changed && row.calendarId ? { rev: row.rev + 1 } : {}) })
      .where(eq(events.id, row.id))
      .returning();
    await carry(tx, row, now!, await changedOnes(tx, row.id), shift);
    if (moved) await askAgain(tx, now!);
    if (set.ownerId !== row.ownerId || set.teamCalendarId !== row.teamCalendarId) {
      await tx.update(events).set({ ownerId: set.ownerId, teamCalendarId: set.teamCalendarId, ...(set.ownerId ? { attendees: set.attendees } : {}) }).where(eq(events.seriesId, row.id));
      const people = set.teamCalendarId ? await peopleIn(tx, set.teamCalendarId) : undefined;
      if (people) await keepOnly(tx, eq(events.seriesId, row.id), people);
    }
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
    if (!one && !changed && set.category === main.category && JSON.stringify([...set.attendees].sort()) === JSON.stringify([...main.attendees].sort())) return main;
    const sequence = changed ? main.sequence + 1 : main.sequence;
    if (changed) await tx.update(events).set({ sequence }).where(eq(events.id, main.id));
    const its = { ...set, sequence, ...(moved ? { movedSequence: sequence } : {}) };
    const [now] = one
      ? await tx.update(events).set(its).where(eq(events.id, one.id)).returning()
      : await tx
          .insert(events)
          .values({ id: newId("evt"), workspaceId: s.workspaceId, createdBy: main.createdBy, tz: main.tz, uid: main.uid, movedSequence: main.movedSequence, seriesId: main.id, slot, ...its })
          .returning();
    if (moved) await askAgain(tx, main, slot);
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
  async function changeFollowing(tx: Tx, s: Session, row: EventRow, slot: Date, input: EventInput, given: ReturnType<typeof clean>, had: EventGuestRow[], box: MailboxRow | null): Promise<EventRow> {
    const tz = row.allDay ? "UTC" : input.tz ? validZone(input.tz) : row.tz;
    const old = fromRule(row.rule!, row.tz);
    const all = times(row.startsAt, row.tz, row.rule!);
    const left = all.filter((d) => d >= slot);
    const asked = settle(input.repeat === undefined ? old : input.repeat, given, tz, weekdayOf(slot, row.tz));
    const unchanged = same(asked.repeat, old);
    let repeat = turn(asked.repeat, old, slot, row.tz, given.startsAt, tz);
    // Moved to another day, it repeats on that one from then on.
    const set = unchanged ? given : asked.set;
    const shift = repeat?.on ? monthlyShift(slot, row.tz, set.startsAt, tz, repeat.on) : shifter(row, slot, set.startsAt, tz, true);
    if (unchanged && repeat) repeat = old.count ? { ...repeat, count: left.length } : old.until ? { ...repeat, until: dayOf(shift(left.at(-1)!), tz) } : repeat;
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
          if (Object.keys(kept).length !== Object.keys(g.slots).length) await core.emit(tx, { workspaceId: box.workspaceId }, "events", main.id, await hears(tx, main));
          continue;
        }
      }
      const system = { workspaceId: box.workspaceId };
      await core.notify(tx, system, main.createdBy, "answered", { kind: "event", id: about.id }, `${g.name || g.email} ${ANSWERS[a.status]}: ${about.title}`);
      await core.emit(tx, system, "events", main.id, await hears(tx, main));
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

  async function make(tx: Tx, s: Session, input: EventInput, /** Tells nobody here: whoever asks does that. */ quiet = false, /** Before guests are told. */ then?: (e: EventRow) => Promise<unknown>): Promise<EventRow> {
    const given = clean(s, input);
    const tz = given.allDay ? "UTC" : validZone(input.tz);
    const calendarId = input.calendarId ?? null;
    mustFit({ calendarId, ownerId: given.ownerId, teamCalendarId: given.teamCalendarId, allDay: given.allDay }, input);
    await fitCalendar(tx, s, given);
    const { repeat, set } = settle(input.repeat ?? null, given, tz);
    const id = newId("evt");
    if (calendarId) {
      const c = await holdCalendar(tx, calendarId, s);
      if (c?.ownerId !== s.user.id) throw new TeamError("not_found", "That calendar isn't connected.");
      if (c.readOnly) throw new TeamError("invalid", "Events can't be added to that calendar.");
    }
    const callAt = (which: string) => new URL(`/call/${which}`, baseUrl).toString();
    if (linksCalls) {
      // A copy of an event leads to its own call, not to the first one's.
      const other = new RegExp(`${callAt("evt_").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\w+`, "g");
      set.location = set.location.replace(other, callAt(id));
      set.body = set.body.replace(other, callAt(id));
    }
    if (input.callLink && linksCalls && !set.allDay && !`${set.location} ${set.body}`.includes(callAt(id))) {
      const link = callAt(id);
      if (set.location) set.body = `${set.body}${set.body ? "\n\n" : ""}Join the call: ${link}`;
      else set.location = link;
    }
    const [row] = await tx.insert(events).values({ id, workspaceId: s.workspaceId, createdBy: s.user.id, tz, uid: `${id.toLowerCase()}@docket`, ...(calendarId ? { calendarId, rev: 1 } : {}), ...set, ...ruleFor(repeat, set.startsAt, set.endsAt, tz) }).returning();
    const told = await core.recordText(tx, s, { kind: "event", id }, set.body);
    await shareFiles(tx, s, row!, null, input.uploads);
    if (!quiet) await notifyChange(tx, s, row!, null, true, told);
    await then?.(row!);
    await invite(tx, s, row!, [], null, input, { changed: false, moved: false });
    await core.emit(tx, s, "events", id, await hears(tx, row!));
    return row!;
  }

  function minutesOf(n: number | null): number | null {
    if (n !== null && !(REMINDERS as readonly number[]).includes(n)) throw new TeamError("invalid", "Choose one of the times to be reminded.");
    return n;
  }

  /** `wanted` can be worked out from the event as it is once nobody else can change it: the time that's meant, and its guests. */
  async function change(tx: Tx, s: Session, id: string, wanted: EventInput | Revision, which: Which = {}): Promise<{ id: string; at: Date | null }> {
    const { main, row } = await open(tx, s, id, typeof wanted === "function" ? undefined : wanted.teamCalendarId);
    const had = await guestsOf(tx, main.id);
    const asItIs = async () => {
      if (row.seriesId || !main.rule) return row;
      const slot = slotOf(main, which.at);
      return (which.scope === "this" && (await changedOnes(tx, id)).find((o) => iso(o.slot!) === iso(slot))) || at(main, slot);
    };
    const its = await asItIs();
    const input = typeof wanted === "function" ? wanted(its, had) : wanted;
    // One time can have a category of its own.
    const set = clean(s, input.category === undefined ? { ...input, category: its.category } : input, main);
    if (set.allDay !== main.allDay && main.rule) throw new TeamError("invalid", "A repeating event can't be changed to all day, or back. Make a new one instead.");
    mustFit({ ...main, ownerId: set.ownerId, teamCalendarId: set.teamCalendarId, allDay: set.allDay }, input, had);
    mustBeAllowed(row, set);
    await fitCalendar(tx, s, set, main);
    if ((set.ownerId !== main.ownerId || set.teamCalendarId !== main.teamCalendarId) && (row.seriesId || (main.rule && (which.scope ?? "all") !== "all"))) throw new TeamError("invalid", "Every time of a repeating event is seen by the same people. To change who sees it, choose to change all of them.");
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
    const [before, after] = [await hears(tx, main), await hears(tx, now)];
    await core.emit(tx, s, "events", now.id, before && after ? [...new Set([...before, ...after])] : undefined);
    return { id: now.id, at: to };
  }

  /** For the booking pages, which work for people without a session. Never hands out what an event is. */
  const desk = {
    /**
     * When each of these people is taken: events they're in, events only they can see, and
     * everything in their connected calendars. An all-day event takes the whole day by `zoneOf` their clock.
     */
    async busy(tx: Tx, workspaceId: string, people: string[], from: Date, to: Date, zoneOf: (id: string) => string, o: { /** Leaves this event out. */ except?: string | undefined; /** Only counts what everyone can see. */ openly?: ((id: string) => boolean) | undefined; /** Whose question it is: what they can see themselves counts too. */ asker?: Session | undefined } = {}): Promise<Map<string, Busy[]>> {
      const out = new Map(people.map((p) => [p, [] as Busy[]]));
      for (const who of people) {
        const theirs = tx.select({ id: calendars.id }).from(calendars).where(eq(calendars.ownerId, who));
        const ignored = new Set((await tx.select({ id: calendars.id }).from(calendars).where(and(eq(calendars.ownerId, who), eq(calendars.busy, false)))).map((c) => c.id));
        const said = new Map((await tx.select({ a: eventAnswers }).from(eventAnswers).innerJoin(events, eq(events.id, eventAnswers.eventId)).where(and(eq(events.workspaceId, workspaceId), eq(eventAnswers.userId, who)))).map(({ a }) => [a.eventId, a]));
        const which = and(eq(events.workspaceId, workspaceId), o.except ? ne(events.id, o.except) : undefined, o.openly?.(who) ? and(isNull(events.ownerId), o.asker ? openTo(tx, o.asker, events.teamCalendarId) : isNull(events.teamCalendarId)) : undefined, or(eq(events.ownerId, who), sql`${events.attendees} @> ${JSON.stringify([who])}::jsonb`, inArray(events.calendarId, theirs)));
        // A repeating event someone was added to, or taken off, for one time: that time has its own row, and `spread` leaves it out of the rest.
        for (const e of await spread(tx, which, new Date(from.getTime() - DAY), new Date(to.getTime() + DAY))) {
          // What their own calendar says is free, or was declined there. Others in it may still be going.
          if (e.remote?.free && e.createdBy === who) continue;
          if ((e.calendarId && ignored.has(e.calendarId)) || answerOf(said.get(mainOf(e)), e, who) === "declined") continue;
          out.get(who)!.push(e.allDay ? { start: fromWallClock(e.startsAt.getTime(), zoneOf(who)), end: fromWallClock(e.endsAt.getTime(), zoneOf(who)) } : { start: e.startsAt.getTime(), end: e.endsAt.getTime() });
        }
      }
      return out;
    },
    make,
    change,
    sendingBox,
    /** Calls off something booked, for its guest. It stays in the calendar, marked, so its people see what happened to it. */
    async callOff(tx: Tx, s: ForGuest, id: string): Promise<EventRow> {
      const { main } = await open(tx, s, id);
      const had = await guestsOf(tx, id);
      const box = await boxFor(tx, s, main, had);
      const [now] = await tx.update(events).set({ title: `Cancelled: ${main.title}`.slice(0, LIMITS.title), mailboxId: null, ...next(main, false) }).where(eq(events.id, id)).returning();
      if (box) await tell(tx, s, box, { ...main, sequence: now!.sequence }, had, "CANCEL", [main], false);
      await tx.delete(eventGuests).where(eq(eventGuests.eventId, id));
      await tx.delete(eventAnswers).where(eq(eventAnswers.eventId, id));
      if (main.attendees.length) await tx.insert(eventAnswers).values(main.attendees.map((userId) => ({ eventId: id, userId, status: "declined" as const })));
      await core.emit(tx, s, "events", id, await hears(tx, main));
      return now!;
    },
  };

  const FIRST_SETTINGS: CalendarSettings = { remind: DEFAULT_REMINDER, remindSynced: true, shareBusy: false, callLinks: false, tz: "UTC" };
  const LATE = 5 * 60_000;

  const service = {
    /** Everything overlapping `[from, to)`, each time of a repeating event on its own. */
    async between(session: Session | null, from: Date, to: Date): Promise<EventItem[]> {
      const s = core.allow(session, "viewer");
      const own = new Map((await db.select().from(calendars).where(and(eq(calendars.workspaceId, s.workspaceId), eq(calendars.ownerId, s.user.id)))).map((c) => [c.id, c]));
      const hidden = [...own.values()].filter((c) => !c.shown).map((c) => c.id);
      const teams = new Map((await db.select().from(teamCalendars).where(and(eq(teamCalendars.workspaceId, s.workspaceId), openTo(db, s, teamCalendars.id)))).map((c) => [c.id, c]));
      const out = [...teams.values()].filter((c) => c.hiddenBy.includes(s.user.id)).map((c) => c.id);
      const all = await spread(db, and(visible(s), hidden.length ? or(isNull(events.calendarId), notInArray(events.calendarId, hidden)) : undefined, out.length ? or(isNull(events.teamCalendarId), notInArray(events.teamCalendarId, out)) : undefined), from, to, 1000);
      const ids = [...new Set(all.map(mainOf))];
      const said = new Map((ids.length ? await db.select().from(eventAnswers).where(and(eq(eventAnswers.userId, s.user.id), inArray(eventAnswers.eventId, ids))) : []).map((a) => [a.eventId, a]));
      const invited = new Set((ids.length ? await db.selectDistinct({ id: eventGuests.eventId }).from(eventGuests).where(inArray(eventGuests.eventId, ids)) : []).map((g) => g.id));
      return all
        .map((e) => ({ ...redact(s, e), outside: invited.has(mainOf(e)) || (e.createdBy === s.user.id && !!e.remote?.guests?.length), answer: e.createdBy === s.user.id && e.remote?.answer ? e.remote.answer : e.attendees.includes(s.user.id) ? answerOf(said.get(mainOf(e)), e, s.user.id) : null, colour: e.teamCalendarId ? teams.get(e.teamCalendarId)?.colour : e.calendarId ? own.get(e.calendarId)?.colour : undefined, teamCalendar: e.teamCalendarId ? teams.get(e.teamCalendarId)?.name : undefined, closed: e.teamCalendarId !== null && !teams.get(e.teamCalendarId)?.everyone }))
        .sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
    },

    /** Every one this person can see. A repeating one is there once, with any of its times that were changed. */
    async everything(session: Session | null): Promise<EventRow[]> {
      const s = core.allow(session, "viewer");
      return db.select().from(events).where(visible(s)).orderBy(asc(events.startsAt), asc(events.id));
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
        ? { name: PROVIDER_NAME[cal.provider], owner: core.nameOf(s, cal.ownerId)!, mine: own, address: own ? cal.address : null, url: own ? (row.remote?.url ?? null) : null, locked: !!row.remote?.locked, keepBody: !!row.remote?.keepBody, repeats: own && !!row.remote?.series, answer: own ? (row.remote?.answer ?? null) : null, guests: own ? (row.remote?.guests ?? []) : [], waiting: row.rev !== row.syncedRev, problem: own ? row.syncError : null }
        : null;
      let box: MailboxRow | null = null;
      if (main!.mailboxId && guests.length) box = await mail.mustSeeBox(db, s, main!.mailboxId).catch(() => null);
      const said = await db.select().from(eventAnswers).where(eq(eventAnswers.eventId, main!.id));
      const people = event.attendees.map((id): PersonView => ({ id, name: core.nameOf(s, id)!, status: answerOf(said.find((a) => a.userId === id), event, id) }));
      const [reminder] = await db.select().from(eventReminders).where(and(eq(eventReminders.eventId, main!.id), eq(eventReminders.userId, s.user.id)));
      const [team] = main!.teamCalendarId ? await db.select({ id: teamCalendars.id, name: teamCalendars.name, colour: teamCalendars.colour, everyone: teamCalendars.everyone }).from(teamCalendars).where(eq(teamCalendars.id, main!.teamCalendarId)) : [];
      return {
        event: redact(s, event),
        people,
        /** This person's own answer, if they're asked. */
        answer: people.find((p) => p.id === s.user.id)?.status ?? null,
        /** Minutes before, or null for none, if they chose something for this event. */
        reminder: reminder ? { minutes: reminder.minutes, more: reminder.more.length ? reminder.more : undefined } : null,
        /** The team calendar it's in. */
        team: team ?? null,
        /** Where it's held online, if it says so. */
        meeting: meetingLink(event),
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
      return db.transaction((tx) => change(tx, s, id, input, which));
    },

    /** Changes an event by what it is at that moment, so nothing saved in between is lost. */
    async revise(session: Session | null, id: string, revision: Revision, which: Which = {}): Promise<{ id: string; at: Date | null }> {
      const s = core.allow(session, "editor");
      return db.transaction((tx) => change(tx, s, id, revision, which));
    },

    /** Gives an event another time and leaves the rest as it is. */
    async move(session: Session | null, id: string, to: { startsAt: Date; endsAt: Date }, which: Which = {}): Promise<{ id: string; at: Date | null }> {
      const s = core.allow(session, "editor");
      return db.transaction((tx) => change(tx, s, id, (e) => ({ title: e.title, body: e.body, location: e.location, attendees: e.attendees, ...to }), which));
    },

    /** Says whether this person is coming. For a repeating event, to one time of it or to all. */
    async answer(session: Session | null, id: string, status: string, which: { at?: Date | undefined; all?: boolean | undefined } = {}): Promise<void> {
      const s = core.allow(session, "viewer");
      if (!isAnswer(status)) throw new TeamError("invalid", "Answer yes, no or maybe.");
      const said: Answer = status;
      await db.transaction(async (tx) => {
        const [found] = await tx.select().from(events).where(mine(s, id));
        if (!found) throw notFound();
        // Held, so a change of time can't slip in between.
        const [main] = await tx.select().from(events).where(eq(events.id, mainOf(found))).for("update");
        const [row] = await tx.select().from(events).where(mine(s, id));
        if (!main || !row) throw notFound();
        if (!row.attendees.includes(s.user.id)) throw new TeamError("invalid", "You aren't asked to this event.");
        const [had] = await tx.select().from(eventAnswers).where(and(eq(eventAnswers.eventId, main.id), eq(eventAnswers.userId, s.user.id)));
        const slot = row.slot ?? (main.rule && !which.all ? slotOf(main, which.at) : null);
        const key = slot && !which.all ? iso(slot) : null;
        const first: GuestStatus = main.createdBy === s.user.id ? "accepted" : "asked";
        const before = (key && had?.slots[key]) || had?.status || first;
        const set = key ? { status: had?.status ?? first, slots: { ...had?.slots, [key]: said } } : { status: said, slots: {} };
        await tx.insert(eventAnswers).values({ eventId: main.id, userId: s.user.id, ...set }).onConflictDoUpdate({ target: [eventAnswers.eventId, eventAnswers.userId], set });
        // From nobody, so it reads as an answer rather than as something they did to the event.
        if (before !== said && main.createdBy !== s.user.id) await core.notify(tx, { workspaceId: s.workspaceId }, main.createdBy, "answered", { kind: "event", id: row.id }, `${s.user.name} ${ANSWERS[said]}: ${row.title}`);
        await core.emit(tx, s, "events", main.id, await hears(tx, main));
      });
    },

    // ---- Settings and reminders

    /** Whether an event can be given a link to its call. */
    linksCalls,

    async settings(session: Session | null): Promise<CalendarSettings> {
      const s = core.allow(session, "viewer");
      const [p] = await db.select().from(calendarPrefs).where(and(eq(calendarPrefs.workspaceId, s.workspaceId), eq(calendarPrefs.userId, s.user.id)));
      return p ? { remind: p.remind, remindSynced: p.remindSynced, shareBusy: p.shareBusy, callLinks: p.callLinks, tz: p.tz } : { ...FIRST_SETTINGS, tz: "" };
    },
    async saveSettings(session: Session | null, input: Omit<CalendarSettings, "callLinks"> & { callLinks?: boolean | undefined }): Promise<void> {
      const s = core.allow(session, "viewer");
      const set = { remind: minutesOf(input.remind), remindSynced: input.remindSynced, shareBusy: input.shareBusy, ...(input.callLinks === undefined ? {} : { callLinks: input.callLinks }), tz: validZone(input.tz) };
      await db.insert(calendarPrefs).values({ workspaceId: s.workspaceId, userId: s.user.id, ...set }).onConflictDoUpdate({ target: [calendarPrefs.workspaceId, calendarPrefs.userId], set });
    },
    /** This person's own reminders for one event and all its times. Null or none at all is no reminder, and undefined goes back to their usual one. */
    async setReminder(session: Session | null, id: string, minutes: number | number[] | null | undefined): Promise<void> {
      const s = core.allow(session, "viewer");
      const [e] = await db.select().from(events).where(mine(s, id));
      if (!e) throw notFound();
      const key = { eventId: mainOf(e), userId: s.user.id };
      if (minutes === undefined) return void (await db.delete(eventReminders).where(and(eq(eventReminders.eventId, key.eventId), eq(eventReminders.userId, key.userId))));
      const all = [...new Set([minutes ?? []].flat())].sort((a, b) => a - b);
      for (const m of all) minutesOf(m);
      if (all.length > MOST_REMINDERS) throw new TeamError("invalid", `Choose ${MOST_REMINDERS} reminders at most.`);
      const set = { minutes: all[0] ?? null, more: all.slice(1) };
      await db.insert(eventReminders).values({ ...key, ...set }).onConflictDoUpdate({ target: [eventReminders.eventId, eventReminders.userId], set });
    },

    /**
     * Worker: reminds people of what's about to start, once for each reminder they want. Those who come to an event are reminded,
     * or whoever made it when it names nobody. Not of all-day events, which have no time to be ready for.
     */
    async remind(now = new Date()): Promise<number> {
      await db.delete(remindersGiven).where(lt(remindersGiven.clearAt, now));
      // A worker that was away a moment still reminds of what has only just begun.
      const soon = (await spread(db, eq(events.allDay, false), new Date(now.getTime() - LATE), new Date(now.getTime() + Math.max(...REMINDERS) * 60_000 + 60_000))).filter((e) => e.startsAt.getTime() > now.getTime() - LATE);
      if (!soon.length) return 0;
      const ids = [...new Set(soon.map(mainOf))];
      const [prefs, chosen, said, zones, cals, off] = await Promise.all([
        db.select().from(calendarPrefs),
        db.select().from(eventReminders).where(inArray(eventReminders.eventId, ids)),
        db.select().from(eventAnswers).where(inArray(eventAnswers.eventId, ids)),
        db.select({ workspaceId: noticeSettings.workspaceId, userId: noticeSettings.userId, tz: noticeSettings.tz }).from(noticeSettings),
        db.select({ id: calendars.id, ownerId: calendars.ownerId, busy: calendars.busy }).from(calendars),
        db.select({ id: bookings.eventId }).from(bookings).where(and(inArray(bookings.eventId, ids), isNotNull(bookings.cancelledAt))),
      ]);
      const cancelled = new Set(off.map((b) => b.id));
      const key = (a: string, b: string) => `${a} ${b}`;
      const prefsOf = new Map(prefs.map((p) => [key(p.workspaceId, p.userId), p]));
      const zoneOf = new Map(zones.map((z) => [key(z.workspaceId, z.userId), z.tz]));
      const chosenBy = new Map(chosen.map((c) => [key(c.eventId, c.userId), c]));
      const saidBy = new Map(said.map((a) => [key(a.eventId, a.userId), a]));
      let given = 0;
      for (const e of soon) {
        if (cancelled.has(mainOf(e))) continue;
        const cal = cals.find((c) => c.id === e.calendarId);
        for (const who of e.attendees.length ? e.attendees : [e.ownerId ?? e.createdBy]) {
          const p = prefsOf.get(key(e.workspaceId, who)) ?? { ...FIRST_SETTINGS, tz: null };
          const own = chosenBy.get(key(mainOf(e), who));
          const theirs = cal?.ownerId === who;
          if (!own && theirs && (!p.remindSynced || !cal.busy || e.remote?.free)) continue;
          // Of those that are due, the last. If several are at once, such as for an event made only just before it, one is enough.
          const due = (own ? [own.minutes, ...own.more] : [p.remind]).filter((m): m is number => m !== null && e.startsAt.getTime() - m * 60_000 <= now.getTime());
          if (!due.length) continue;
          const minutes = Math.min(...due);
          if (answerOf(saidBy.get(key(mainOf(e), who)), e, who) === "declined" || (theirs && e.remote?.answer === "declined")) continue;
          given += await db.transaction(async (tx) => {
            // By the event it's a time of: a time that gets its own title is still the same one.
            const it = { eventId: mainOf(e), userId: who, startsAt: e.startsAt };
            // One for later on may have been given already. Then this one was chosen since, and its moment is over.
            const [later] = await tx.select({ m: remindersGiven.minutes }).from(remindersGiven).where(and(eq(remindersGiven.eventId, it.eventId), eq(remindersGiven.userId, who), eq(remindersGiven.startsAt, e.startsAt), lt(remindersGiven.minutes, minutes))).limit(1);
            if (later) return 0;
            const [first] = await tx.insert(remindersGiven).values({ ...it, minutes, clearAt: new Date(e.startsAt.getTime() + DAY) }).onConflictDoNothing().returning({ id: remindersGiven.eventId });
            if (!first) return 0;
            const tz = p.tz ?? zoneOf.get(key(e.workspaceId, who)) ?? e.tz;
            const time = `${new Intl.DateTimeFormat("en-GB", { weekday: "short", timeZone: tz }).format(e.startsAt)} ${timeOnly(e.startsAt, tz, core.auth.clockOf(who))}`;
            await core.notify(tx, { workspaceId: e.workspaceId }, who, "reminder", { kind: "event", id: e.id }, `${time} (${tz.replaceAll("_", " ")})${e.location ? `, ${e.location}` : ""}`);
            return 1;
          });
        }
      }
      return given;
    },

    // ---- Starting from another event

    /** Keeps what an event is, without its day, for new ones to start from. The time of day is by the clock in `tz`. `at` is which time of one that repeats. */
    async saveTemplate(session: Session | null, id: string, name: string, tz: string, at?: Date): Promise<string> {
      const s = core.allow(session, "editor");
      const { event: e, series } = await service.get(s, id, at);
      if ((await service.templates(s)).length >= 100) throw new TeamError("invalid", "Keep 100 templates at most. Remove one first.");
      const event: EventTemplate = { title: e.title, body: e.body, location: e.location, category: e.category, allDay: e.allDay, time: e.allDay ? "00:00" : localInput(e.startsAt, validZone(tz)).slice(11), minutes: Math.round(length(e) / 60_000), attendees: e.attendees, repeat: series && rezone(series.repeat, e.startsAt, series.tz, e.allDay ? "UTC" : validZone(tz)), isPrivate: e.ownerId !== null, teamCalendarId: e.teamCalendarId };
      // The day it stops belongs to that event, not to the next.
      if (event.repeat?.until) delete event.repeat.until;
      const made = newId("evp");
      await db.insert(eventTemplates).values({ id: made, workspaceId: s.workspaceId, ownerId: s.user.id, name: required(name, "The name", 60), event });
      return made;
    },
    async templates(session: Session | null): Promise<EventTemplateRow[]> {
      const s = core.allow(session, "viewer");
      return db.select().from(eventTemplates).where(and(eq(eventTemplates.workspaceId, s.workspaceId), eq(eventTemplates.ownerId, s.user.id))).orderBy(sql`lower(${eventTemplates.name})`);
    },
    async removeTemplate(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.delete(eventTemplates).where(and(eq(eventTemplates.id, id), eq(eventTemplates.workspaceId, s.workspaceId), eq(eventTemplates.ownerId, s.user.id)));
    },
    /** The categories used in events this person can see. */
    async categories(session: Session | null): Promise<string[]> {
      const s = core.allow(session, "viewer");
      return (await db.selectDistinct({ c: events.category }).from(events).where(and(visible(s), ne(events.category, ""))).orderBy(events.category).limit(100)).map((r) => r.c);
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
        await core.emit(tx, s, "events", main.id, await hears(tx, main));
      });
    },
  };
  return { service, desk };
}
export type BookingDesk = ReturnType<typeof createEvents>["desk"];
