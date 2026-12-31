/** Notifications in words, and when someone wants them outside the app. Shared by server and browser. */
import { addDays, fromLocal } from "./time";

export const NOTIFICATION_TYPES = ["mention", "assigned", "comment", "reply", "dm", "mail", "invited", "answered", "booked", "reminder", "remindme", "taskdue", "followup", "call", "reaction"] as const;
export type NotificationType = (typeof NOTIFICATION_TYPES)[number];

/** What people choose between, and which notifications each covers. */
export const NOTICE_KINDS = {
  mentions: ["mention"],
  assigned: ["assigned"],
  replies: ["comment", "reply"],
  direct: ["dm"],
  events: ["invited", "answered", "booked", "reminder", "remindme", "taskdue", "followup"],
  calls: ["call"],
  mail: ["mail"],
  reactions: ["reaction"],
} as const satisfies Record<string, readonly NotificationType[]>;
export type NoticeKind = keyof typeof NOTICE_KINDS;
export const NOTICE_KIND_LABEL: Record<NoticeKind, string> = {
  mentions: "Mentions",
  assigned: "Things given to you",
  replies: "Comments and replies",
  direct: "Direct messages",
  events: "Reminders, invitations, answers and bookings",
  calls: "Calls that start",
  mail: "New mail",
  reactions: "Reactions to your messages",
};
/** Chosen to start with, once someone turns anything on. Mail and reactions can be a lot. */
export const FIRST_KINDS: NoticeKind[] = ["mentions", "assigned", "replies", "direct", "events", "calls"];
export const kindOf = (type: NotificationType): NoticeKind => (Object.keys(NOTICE_KINDS) as NoticeKind[]).find((k) => (NOTICE_KINDS[k] as readonly string[]).includes(type))!;

/** One line for each type, for choosing which reach the inbox. */
export const NOTICE_TYPE_LABEL: Record<NotificationType, string> = {
  mention: "Mentions of you",
  assigned: "Things given to you",
  comment: "Comments on your things",
  reply: "Replies in conversations you're in",
  dm: "Direct messages",
  mail: "New mail",
  invited: "Being added to an event or a channel",
  answered: "Answers to your invitations",
  booked: "Bookings with you",
  reminder: "Event reminders",
  remindme: "Reminders you set yourself",
  taskdue: "Task reminders",
  followup: "People and companies to get in touch with",
  call: "Calls in your conversations",
  reaction: "Reactions to your messages",
};

/** Where a notification comes from: the kinds of thing each part of the app has. */
export const INBOX_SOURCES = {
  mail: ["thread"],
  chat: ["channel", "message", "call"],
  tasks: ["task"],
  notes: ["note", "canvas"],
  events: ["event"],
  records: ["row", "company", "contact"],
} as const satisfies Record<string, readonly string[]>;
export type InboxSource = keyof typeof INBOX_SOURCES;
export const INBOX_SOURCE_LABEL: Record<InboxSource, string> = { mail: "Mail", chat: "Chat", tasks: "Tasks", notes: "Notes and canvases", events: "Events", records: "Databases and contacts" };

/** What someone keeps out of their inbox, and what they want at the top of it. */
export interface InboxRules {
  offTypes: NotificationType[];
  offSources: InboxSource[];
  pinned: NotificationType[];
}
export const NO_RULES: InboxRules = { offTypes: [], offSources: [], pinned: [] };
/** The kinds of thing someone's rules keep out. */
export const offKinds = (rules: InboxRules): string[] => rules.offSources.flatMap((x) => [...INBOX_SOURCES[x]]);
/** Asked for one by one, so nothing said about a kind of thing or a part of the app keeps them out. */
export const ASKED_FOR: readonly NotificationType[] = ["remindme"];
/** Whether a notification gets into this person's inbox at all. */
export const reachesInbox = (rules: InboxRules, type: NotificationType, kind: string): boolean => ASKED_FOR.includes(type) || (!rules.offTypes.includes(type) && !offKinds(rules).includes(kind));
/** Only what's known, each once and in the usual order. Something that never arrives can't be at the top. */
export function cleanRules(input: { offTypes: readonly string[]; offSources: readonly string[]; pinned: readonly string[] }): InboxRules {
  const offTypes = NOTIFICATION_TYPES.filter((t) => input.offTypes.includes(t) && !ASKED_FOR.includes(t));
  return {
    offTypes,
    offSources: (Object.keys(INBOX_SOURCES) as InboxSource[]).filter((x) => input.offSources.includes(x)),
    pinned: NOTIFICATION_TYPES.filter((t) => input.pinned.includes(t) && !offTypes.includes(t)),
  };
}

/** What happened, to go between who did it and what it's about. */
export const HAPPENED: Record<NotificationType, string> = {
  mention: "mentioned you in",
  assigned: "gave you",
  comment: "commented on",
  reply: "replied to",
  dm: "sent you a message",
  mail: "New mail in",
  invited: "added you to",
  booked: "A booking:",
  answered: "An answer about",
  reminder: "Starting soon:",
  remindme: "You asked to be reminded of",
  taskdue: "A reminder about",
  followup: "Time to follow up with",
  call: "is in a call you can join:",
  reaction: "reacted to",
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
  booked: "A booking with you was made or changed.",
  answered: "Someone answered an invitation.",
  reminder: "Something in your calendar starts soon.",
  remindme: "Here's a reminder you asked for.",
  taskdue: "There's a reminder about one of your tasks.",
  followup: "It's time to follow up with someone.",
  call: "Someone started a call.",
  reaction: "Someone reacted to your message.",
};
export const sentence = (n: { type: NotificationType; actorName: string | null; title: string }): string => `${n.actorName ? `${n.actorName} ` : ""}${HAPPENED[n.type]}${n.type === "dm" ? "" : ` ${n.title}`}`;
export const waiting = (n: number): string => (n === 1 ? "1 thing is waiting for you" : `${n} things are waiting for you`);

/** What's due today, in one line. Without `details` it only says how much. */
export function dueToday(titles: string[], details: boolean): string {
  const short = (t: string) => (t.length > 60 ? `${t.slice(0, 58).trimEnd()}…` : t);
  const [first = "", ...rest] = titles;
  if (!rest.length) return details ? `Due today: ${short(first)}` : "Something of yours is due today.";
  return details ? `${titles.length} things are due today: ${short(first)}, and ${rest.length} more` : `${titles.length} things of yours are due today.`;
}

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
