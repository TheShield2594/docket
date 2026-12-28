/** What people choose in the calendar. Shared by server and browser. */
import type { Repeat } from "./repeat";

export const CALENDAR_COLOURS = ["grey", "blue", "green", "pink", "coral", "violet", "teal"] as const;
export type CalendarColour = (typeof CALENDAR_COLOURS)[number];
export const isColour = (x: string): x is CalendarColour => (CALENDAR_COLOURS as readonly string[]).includes(x);

/** Minutes before an event to be reminded. */
export const REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440] as const;
export const DEFAULT_REMINDER = 10;
/** For one event. */
export const MOST_REMINDERS = 5;
export const remindText = (minutes: number | null): string =>
  minutes === null ? "No reminder" : minutes === 0 ? "When it starts" : minutes < 60 ? `${minutes} minutes before` : minutes === 1440 ? "A day before" : minutes === 60 ? "An hour before" : `${minutes / 60} hours before`;

export type Answer = "accepted" | "tentative" | "declined";
export const ANSWER_LABEL: Record<Answer, string> = { accepted: "Yes", tentative: "Maybe", declined: "No" };
export const isAnswer = (x: string): x is Answer => Object.hasOwn(ANSWER_LABEL, x);

/** What an event is made from again. It has a time of day and a length, but no day. */
export interface EventTemplate {
  title: string;
  body: string;
  location: string;
  category: string;
  allDay: boolean;
  /** `09:30`, where whoever saved it was. */
  time: string;
  minutes: number;
  attendees: string[];
  repeat: Repeat | null;
  isPrivate: boolean;
  teamCalendarId: string | null;
}

const URLS = /https:\/\/[^\s<>()"'\]]+/g;
/** Whose links in the details are for joining. A link given as the place always is. */
const MEETS = /(^|\.)(meet\.google\.com|zoom\.us|teams\.microsoft\.com|teams\.live\.com|webex\.com|whereby\.com|meet\.jit\.si)$/;
/** Where an event is held online, if it says so. */
export function meetingLink(e: { location: string; body: string }): string | null {
  const links = (text: string) => (text.match(URLS) ?? []).map((u) => u.replace(/[.,;:!?]+$/, "")).filter((u) => URL.canParse(u));
  return links(e.location)[0] ?? links(e.body).find((u) => MEETS.test(new URL(u).hostname)) ?? null;
}
