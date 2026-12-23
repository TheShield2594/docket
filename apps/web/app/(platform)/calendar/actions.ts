"use server";

import { MAX_TIMES, type Frequency, type Repeat } from "@platform/team/repeat";
import type { Session } from "@platform/auth";
import { SIGN_IN_MINUTES, type EventScope } from "@platform/team/server";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { attempt, maybe, text } from "@/lib/actions";
import { addDays, fromLocal, validZone } from "@/lib/dates";
import { CALENDAR_COOKIE } from "@/lib/mail";
import { team } from "@/lib/platform";

/** Sends invitations, and changes to a connected calendar, once the page has been answered. The worker tries again if this can't. */
const sendSoon = (s: Session) => after(() => Promise.all([team().mail.deliver(), team().calendars.sync(s, false)]).then(() => {}));

/** Undefined when the form doesn't have it: then it stays as it is. */
function repeatOf(data: FormData): Repeat | null | undefined {
  const freq = maybe(data, "repeat");
  if (freq === undefined) return undefined;
  if (!freq) return null;
  const every = Number(text(data, "every"));
  return text(data, "stops") === "count" ? { freq: freq as Frequency, every, count: Math.min(Number(text(data, "count")), MAX_TIMES + 1) } : { freq: freq as Frequency, every, until: text(data, "until") };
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
      tz,
      attendees: data.getAll("attendee").map(String),
      repeat: repeatOf(data),
      guests: maybe(data, "guests"),
      mailboxId: text(data, "mailbox") || undefined,
      isPrivate: visible === undefined ? undefined : visible === "me",
      calendarId: text(data, "calendar") || undefined,
    };
    if (id) {
      const now = await team().events.update(s, id, input, { scope: scopeOf(text(data, "scope")), at: at ? new Date(at) : undefined });
      to = `${now.id}${now.at ? `?at=${now.at.toISOString()}` : ""}`;
    } else to = (await team().events.create(s, input)).id;
    await share(s, to.split("?")[0]!, data.getAll("uploaded").map(String));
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

/** Files added in the form are private until now, as who can see the event could still change. If everyone can, they can see the files too. */
async function share(s: Session, eventId: string, uploaded: string[]): Promise<void> {
  if (!uploaded.length) return;
  const { event } = await team().events.get(s, eventId);
  if (event.ownerId) return;
  for (const id of uploaded) if (event.body.includes(id)) await team().files.move(s, id, { home: "shared" });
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
