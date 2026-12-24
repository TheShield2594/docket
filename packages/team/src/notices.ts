/** Notifications in words, and when someone wants them outside the app. Shared by server and browser. */
export const NOTIFICATION_TYPES = ["mention", "assigned", "comment", "reply", "dm", "mail", "invited", "answered", "booked"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** What people choose between, and which notifications each covers. */
export const NOTICE_KINDS = {
  mentions: ["mention"],
  assigned: ["assigned"],
  replies: ["comment", "reply"],
  direct: ["dm"],
  events: ["invited", "answered", "booked"],
  mail: ["mail"],
} as const satisfies Record<string, readonly NotificationType[]>;
export type NoticeKind = keyof typeof NOTICE_KINDS;
export const NOTICE_KIND_LABEL: Record<NoticeKind, string> = {
  mentions: "Mentions",
  assigned: "Things given to you",
  replies: "Comments and replies",
  direct: "Direct messages",
  events: "Invitations, answers and bookings",
  mail: "New mail",
};
/** Chosen to start with, once someone turns anything on. Mail can be a lot. */
export const FIRST_KINDS: NoticeKind[] = ["mentions", "assigned", "replies", "direct", "events"];
export const kindOf = (type: NotificationType): NoticeKind => (Object.keys(NOTICE_KINDS) as NoticeKind[]).find((k) => (NOTICE_KINDS[k] as readonly string[]).includes(type))!;

/** What happened, to go between who did it and what it's about. */
export const HAPPENED: Record<NotificationType, string> = {
  mention: "mentioned you in",
  assigned: "gave you",
  comment: "commented on",
  reply: "replied to",
  dm: "sent you a message",
  mail: "New mail in",
  invited: "added you to",
  booked: "Someone booked",
  answered: "A guest answered about",
};
/** The same without saying who or what. This is what goes through other companies' servers. */
export const GENERIC: Record<NotificationType, string> = {
  mention: "Someone mentioned you.",
  assigned: "Something was given to you.",
  comment: "There's a new comment for you.",
  reply: "Someone replied to you.",
  dm: "You have a new direct message.",
  mail: "You have new mail.",
  invited: "You were added to something.",
  booked: "Someone booked a time with you.",
  answered: "A guest answered an invitation.",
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
/** Minutes until quiet hours end, or 0 outside them. */
export function quietFor(q: Quiet, at: Date): number {
  if (q.quietFrom === null || q.quietTo === null) return 0;
  const { minute } = clock(at, q.tz);
  const since = (minute - q.quietFrom + DAY) % DAY;
  const length = (q.quietTo - q.quietFrom + DAY) % DAY;
  return since < length ? length - since : 0;
}
/** Minutes until quiet hours start, or null without any. */
export function untilQuiet(q: Quiet, at: Date): number | null {
  return q.quietFrom === null ? null : (q.quietFrom - clock(at, q.tz).minute + DAY) % DAY;
}
/** The day whose digest is due: today's from `hour` on, and yesterday's until then. */
export function digestDay(at: Date, tz: string, hour: number): string {
  const { day, minute } = clock(at, tz);
  return minute >= hour * 60 ? day : new Date(Date.parse(`${day}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}
export const asTime = (minute: number): string => `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
export function readTime(text: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(text);
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}
