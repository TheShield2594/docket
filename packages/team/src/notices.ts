/** Notifications in words, and when someone wants them outside the app. Shared by server and browser. */
import { addDays, fromLocal } from "./time";

export const NOTIFICATION_TYPES = ["mention", "assigned", "shared", "comment", "reply", "dm", "mail", "invited", "answered", "booked", "reminder"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** What people choose between, and which notifications each covers. */
export const NOTICE_KINDS = {
  mentions: ["mention"],
  assigned: ["assigned", "shared"],
  replies: ["comment", "reply"],
  direct: ["dm"],
  events: ["invited", "answered", "booked", "reminder"],
  mail: ["mail"],
} as const satisfies Record<string, readonly NotificationType[]>;
export type NoticeKind = keyof typeof NOTICE_KINDS;
export const NOTICE_KIND_LABEL: Record<NoticeKind, string> = {
  mentions: "Mentions",
  assigned: "Things given to you",
  replies: "Comments and replies",
  direct: "Direct messages",
  events: "Reminders, invitations, answers and bookings",
  mail: "New mail",
};
/** Chosen to start with, once someone turns anything on. Mail can be a lot. */
export const FIRST_KINDS: NoticeKind[] = ["mentions", "assigned", "replies", "direct", "events"];
export const kindOf = (type: NotificationType): NoticeKind => (Object.keys(NOTICE_KINDS) as NoticeKind[]).find((k) => (NOTICE_KINDS[k] as readonly string[]).includes(type))!;

/** What happened, to go between who did it and what it's about. */
export const HAPPENED: Record<NotificationType, string> = {
  mention: "mentioned you in",
  assigned: "gave you",
  shared: "shared with you",
  comment: "commented on",
  reply: "replied to",
  dm: "sent you a message",
  mail: "New mail in",
  invited: "added you to",
  booked: "A booking:",
  answered: "An answer about",
  reminder: "Starting soon:",
};
/** The same without saying who or what. This is what goes through other companies' servers. */
export const GENERIC: Record<NotificationType, string> = {
  mention: "Someone mentioned you.",
  assigned: "Something was given to you.",
  shared: "Something was shared with you.",
  comment: "There's a new comment for you.",
  reply: "Someone replied to you.",
  dm: "You have a new direct message.",
  mail: "You have new mail.",
  invited: "You were added to something.",
  booked: "A booking with you was made or changed.",
  answered: "Someone answered an invitation.",
  reminder: "Something in your calendar starts soon.",
};
export const sentence = (n: { type: NotificationType; actorName: string | null; title: string }): string => `${n.actorName ? `${n.actorName} ` : ""}${HAPPENED[n.type]}${n.type === "dm" ? "" : ` ${n.title}`}`;
export const waiting = (n: number): string => (n === 1 ? "1 thing is waiting for you" : `${n} things are waiting for you`);

export interface Quiet {
  tz: string;
  /** Minutes after midnight. */
  quietFrom: number | null;
  quietTo: number | null;
}
const DAY = 24 * 60;
/** The day and the minute of it, on the clock in `tz`. */
export function clock(at: Date, tz: string): { day: string; minute: number } {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, minute: Number(p.hour) * 60 + Number(p.minute) };
}
/** The next time it's `minute` on the clock in `tz`, after `at`. Clocks that change on the way are allowed for. */
function next(at: Date, tz: string, minute: number): Date {
  const { day } = clock(at, tz);
  return [day, addDays(day, 1)].map((d) => fromLocal(`${d}T${asTime(minute)}`, tz)).find((t) => t > at) ?? new Date(at.getTime() + 60_000);
}
/** When quiet hours end, or null outside them. */
export function quietEnds(q: Quiet, at: Date): Date | null {
  if (q.quietFrom === null || q.quietTo === null) return null;
  const { minute } = clock(at, q.tz);
  const since = (minute - q.quietFrom + DAY) % DAY;
  return since < (q.quietTo - q.quietFrom + DAY) % DAY ? next(at, q.tz, q.quietTo) : null;
}
/** When quiet hours start next, or null without any. */
export const quietStarts = (q: Quiet, at: Date): Date | null => (q.quietFrom === null ? null : next(at, q.tz, q.quietFrom));
/** The day whose digest is due: today's from `hour` on, and yesterday's until then. */
export function digestDay(at: Date, tz: string, hour: number): string {
  const { day, minute } = clock(at, tz);
  return minute >= hour * 60 ? day : addDays(day, -1);
}
export const asTime = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export function readTime(text: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
