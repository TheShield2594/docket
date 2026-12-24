"use server";

import type { Answer } from "@platform/team/calendar";
import { clock, stretches } from "@platform/team/booking";
import { mentionToken } from "@platform/team/text";
import { MAX_TIMES, type Frequency, type Repeat } from "@platform/team/repeat";
import type { Session } from "@platform/auth";
import { SIGN_IN_MINUTES, type EventScope } from "@platform/team/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { attempt, maybe, text } from "@/lib/actions";
import { addDays, dayOf, fromLocal, localInput, validZone } from "@/lib/dates";
import { CALENDAR_COOKIE } from "@/lib/mail";
import { messageOf, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

/** Sends invitations, and changes to a connected calendar, once the page has been answered. The worker tries again if this can't. */
const sendSoon = (s: Session) => after(() => Promise.all([team().mail.deliver(), team().calendars.sync(s, false)]).then(() => {}));

/** Undefined when the form doesn't have it: then it stays as it is. */
function repeatOf(data: FormData): Repeat | null | undefined {
  const freq = maybe(data, "repeat");
  if (freq === undefined) return undefined;
  if (!freq) return null;
  const days = data.getAll("weekday").map(Number);
  const on = text(data, "on");
  const stops = text(data, "stops");
  return {
    freq: freq as Frequency,
    every: Number(text(data, "every")),
    ...(stops === "count" ? { count: Math.min(Number(text(data, "count")), MAX_TIMES + 1) } : stops === "until" ? { until: text(data, "until") } : {}),
    ...(freq === "weekly" && days.length ? { days } : {}),
    ...(freq === "monthly" && (on === "weekday" || on === "last") ? { on } : {}),
  };
}

/** `at` is the time the form was opened for, when the event repeats. */
export async function saveEvent(id: string | null, at: string | null, data: FormData) {
  const tz = validZone(text(data, "tz"));
  // An all-day event has days instead of times, and its last day is the one before it ends.
  const allDay = data.has("lastDay");
  const visible = maybe(data, "visible");
  let to = "";
  let who!: Session;
  const result = await attempt(async (s) => {
    who = s;
    const input = {
      title: text(data, "title"),
      location: text(data, "location"),
      body: text(data, "body"),
      startsAt: allDay ? new Date(`${text(data, "starts")}T00:00Z`) : timeOf(data, "starts", tz),
      endsAt: allDay ? endOf(text(data, "lastDay")) : timeOf(data, "ends", tz),
      allDay,
      tz,
      attendees: data.getAll("attendee").map(String),
      repeat: repeatOf(data),
      guests: maybe(data, "guests"),
      mailboxId: text(data, "mailbox") || undefined,
      isPrivate: visible === undefined ? undefined : visible === "me",
      calendarId: text(data, "calendar") || undefined,
      uploads: data.getAll("uploaded").map(String),
    };
    if (id) {
      const now = await team().events.update(s, id, input, { scope: scopeOf(text(data, "scope")), at: at ? new Date(at) : undefined });
      to = `${now.id}${now.at ? `?at=${now.at.toISOString()}` : ""}`;
    } else to = (await team().events.create(s, input)).id;
  });
  if (result.error) return result;
  sendSoon(who);
  redirect(`/calendar/${to}`);
}

/** The time in a field, or exactly what it was if nobody changed it. */
function timeOf(data: FormData, key: "starts" | "ends", tz: string): Date {
  const [local, exact] = text(data, `${key}Was`).split(" ");
  return exact && local === text(data, key) ? new Date(exact) : fromLocal(text(data, key), tz);
}

const endOf = (day: string) => new Date(/^\d{4}-\d{2}-\d{2}$/.test(day) ? `${addDays(day, 1)}T00:00Z` : NaN);

const scopeOf = (x: string): EventScope => (x === "this" || x === "following" ? x : "all");

export async function deleteEvent(id: string, scope: EventScope, at: string | null, back: string) {
  let who!: Session;
  const result = await attempt((s) => team().events.remove((who = s), id, { scope: scopeOf(scope), at: at ? new Date(at) : undefined }));
  if (result.error) return result;
  sendSoon(who);
  redirect(back);
}

// ---- On the calendar itself

const timesOf = (starts: string, ends: string) => ({ startsAt: new Date(starts), endsAt: new Date(ends) });

/** An event that was dragged. `at` is the time of a repeating one it was. */
export async function moveEvent(id: string, at: string | null, starts: string, ends: string, scope: EventScope) {
  return attempt(async (s) => {
    await team().events.move(s, id, timesOf(starts, ends), { scope: scopeOf(scope), at: at ? new Date(at) : undefined });
    sendSoon(s);
  });
}
/** An event drawn on the calendar, with nothing but a title. */
export async function addQuickly(title: string, starts: string, ends: string, tz: string) {
  return attempt((s) => team().events.create(s, { title, ...timesOf(starts, ends), tz: validZone(tz), attendees: [s.user.id] }));
}
/** Time kept for a task. Private, as it's one person's own plan. */
export async function planTask(taskId: string, starts: string, ends: string, tz: string) {
  return attempt(async (s) => {
    const { task } = await team().tasks.get(s, taskId);
    await team().events.create(s, { title: task.title, body: mentionToken({ kind: "task", id: task.id, label: task.title }), ...timesOf(starts, ends), tz: validZone(tz), isPrivate: true });
  });
}

// ---- Answers, reminders and finding a time

export async function answerEvent(id: string, at: string | null, status: Answer, all: boolean) {
  return attempt((s) => team().events.answer(s, id, status, { at: at ? new Date(at) : undefined, all }));
}
/** `usual` is whatever they have for every event, and `none` is no reminder. */
export async function remindMe(id: string, minutes: string) {
  return attempt((s) => team().events.setReminder(s, id, minutes === "usual" ? undefined : minutes === "none" ? null : Number(minutes)));
}
export async function saveSettings(data: FormData) {
  const tz = await timeZone();
  return attempt((s) => team().events.saveSettings(s, { remind: text(data, "remind") === "none" ? null : Number(text(data, "remind")), remindSynced: data.has("remindSynced"), shareBusy: data.has("shareBusy"), tz }));
}
/** Moves what someone set for themselves to the zone they're in now. Nine o'clock stays nine o'clock. */
export async function switchZone(zone: string) {
  return attempt(async (s) => {
    const tz = validZone(zone);
    const [settings, hours] = await Promise.all([team().events.settings(s), team().bookings.availability(s)]);
    await team().events.saveSettings(s, { ...settings, tz });
    if (hours) await team().bookings.setAvailability(s, { ...hours, tz });
  });
}

export interface Found {
  people: { id: string; name: string; busy: boolean; partly: boolean }[];
  /** Starts, as typed into a form, when everyone's free. */
  free: string[];
}
/** Who's taken at a time, and when everyone's free in the two weeks from that day. */
export async function findTime(o: { people: string[]; starts: string; ends: string; tz: string; except?: string | undefined }): Promise<Found | { error: string }> {
  const s = await requireSession();
  const tz = validZone(o.tz);
  const [a, b] = [fromLocal(o.starts, tz), fromLocal(o.ends, tz)];
  if (!(b > a)) return { error: "Choose when it starts and ends first." };
  try {
    const minutes = Math.min(1440, Math.round((b.getTime() - a.getTime()) / 60_000));
    const from = dayOf(a, tz) < dayOf(new Date(), tz) ? dayOf(new Date(), tz) : dayOf(a, tz);
    // The day it's on is looked at apart when it's in the past.
    const [at, found] = await Promise.all([team().bookings.teamTimes(s, { people: o.people, minutes, from: dayOf(a, tz), days: 14, tz, except: o.except }), team().bookings.teamTimes(s, { people: o.people, minutes, from, days: 14, tz, except: o.except })]);
    return { people: at.people.map((p) => ({ id: p.id, name: p.name, partly: p.partly, busy: p.busy.some((x) => x.start < b.getTime() && x.end > a.getTime()) })), free: found.free.map((d) => localInput(d, tz)) };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
/** When this person is free in the next week, as words to paste into a message. */
export async function myFreeTimes(): Promise<{ text: string } | { error: string }> {
  const s = await requireSession();
  const tz = await timeZone();
  try {
    const { free } = await team().bookings.teamTimes(s, { people: [s.user.id], minutes: 30, from: dayOf(new Date(), tz), days: 7, tz });
    if (!free.length) return { error: "You aren't free in the next 7 days, in the hours you've set." };
    const days = new Map<string, string[]>();
    for (const { start, end } of stretches(free, 30)) {
      const day = dayOf(start, tz);
      const at = (d: Date) => localInput(d, tz).slice(11);
      days.set(day, [...(days.get(day) ?? []), `${at(start)} to ${dayOf(end, tz) === day ? at(end) : clock(1440)}`]);
    }
    const name = (day: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: "UTC" }).format(new Date(`${day}T12:00:00Z`));
    return { text: [`I'm free at these times (${tz.replaceAll("_", " ")} time):`, ...[...days].map(([d, its]) => `${name(d)}: ${its.join(", ")}`)].join("\n") };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

// ---- Events in connected calendars

export async function answerInvitation(id: string, status: Answer) {
  return attempt((s) => team().calendars.answer(s, id, status));
}
export async function inviteThere(id: string, data: FormData) {
  return attempt((s) => team().calendars.invite(s, id, text(data, "guests")));
}
export async function changeEvery(id: string, allDay: boolean, data: FormData) {
  return attempt((s) => {
    const tz = validZone(text(data, "tz"));
    const [startsAt, endsAt] = allDay ? [new Date(text(data, "startsWas")), new Date(text(data, "endsWas"))] : [timeOf(data, "starts", tz), timeOf(data, "ends", tz)];
    return team().calendars.changeSeries(s, id, { title: text(data, "title"), location: text(data, "location"), body: text(data, "body"), startsAt, endsAt, tz });
  });
}
export async function deleteEvery(id: string, back: string) {
  const result = await attempt((s) => team().calendars.removeSeries(s, id));
  if (result.error) return result;
  redirect(back);
}

// ---- Connected calendars

export async function setUpCalendar(id: string, data: FormData) {
  return attempt((s) => team().calendars.setUp(s, id, { colour: text(data, "colour"), shown: data.has("shown"), busy: data.has("busy"), takesBookings: data.has("takesBookings") }));
}
export async function otherCalendars(id: string): Promise<{ list: { id: string; title: string }[] } | { error: string }> {
  const s = await requireSession();
  try {
    return { list: (await team().calendars.others(s, id)).map((c) => ({ id: c.id, title: c.title })) };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
export async function addCalendar(id: string, other: string) {
  return attempt(async (s) => {
    await team().calendars.add(s, id, other);
    sendSoon(s);
  });
}

/** Sends the person to their calendar's provider to sign in. They come back to /api/calendar/oauth/callback. */
async function signIn(input: { provider: string } | { calendarId: string }) {
  let to = "";
  const result = await attempt(async (s) => {
    const { url, ticket } = await team().calendars.startSignIn(s, input);
    (await cookies()).set(CALENDAR_COOKIE, ticket, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/api/calendar/oauth", maxAge: SIGN_IN_MINUTES * 60 });
    to = url;
  });
  if (result.error) return result;
  redirect(to);
}
export async function connectCalendar(provider: string) {
  return signIn({ provider });
}
export async function reconnectCalendar(calendarId: string) {
  return signIn({ calendarId });
}
export async function syncCalendars() {
  return attempt((s) => team().calendars.sync(s));
}
export async function disconnectCalendar(id: string) {
  return attempt((s) => team().calendars.disconnect(s, id));
}
