/** What people choose in the calendar. Shared by server and browser. */
export const CALENDAR_COLOURS = ["grey", "blue", "green", "pink", "coral", "violet", "teal"] as const;
export type CalendarColour = (typeof CALENDAR_COLOURS)[number];
export const isColour = (x: string): x is CalendarColour => (CALENDAR_COLOURS as readonly string[]).includes(x);

/** Minutes before an event to be reminded. */
export const REMINDERS = [0, 5, 10, 15, 30, 60, 120, 1440] as const;
export const DEFAULT_REMINDER = 10;
export const remindText = (minutes: number | null): string =>
  minutes === null ? "No reminder" : minutes === 0 ? "When it starts" : minutes < 60 ? `${minutes} minutes before` : minutes === 1440 ? "A day before" : minutes === 60 ? "An hour before" : `${minutes / 60} hours before`;

export type Answer = "accepted" | "tentative" | "declined";
export const ANSWER_LABEL: Record<Answer, string> = { accepted: "Yes", tentative: "Maybe", declined: "No" };
export const isAnswer = (x: string): x is Answer => Object.hasOwn(ANSWER_LABEL, x);
