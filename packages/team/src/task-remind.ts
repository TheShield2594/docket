/** When a task's reminders come. Pure: shared by the server and the browser. */
import { fromLocal, validZone } from "./time";

/** Offered when adding a reminder, in minutes before the task is due. */
export const REMIND_BEFORE = [0, 10, 30, 60, 180, 1440, 2880, 10_080] as const;
/** The furthest ahead a reminder can be: four weeks. */
export const REMIND_MOST = 40_320;
/** When a task with a day but no time counts as due, for its reminders. */
export const DEFAULT_DUE_TIME = "09:00";
/** How many reminders a task can have. */
export const REMINDERS_MOST = 5;

/** `HH:MM` on a 24-hour clock. */
export const isTime = (v: unknown): v is string => typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v);

/** The moment to remind someone, or null for a task without a date. `dueTime` is on the clock in `tz`, so it holds when clocks change. */
export function reminderAt(due: { dueOn: string | null; dueTime: string | null; dueTz: string | null }, before: number): Date | null {
  if (!due.dueOn) return null;
  const at = fromLocal(`${due.dueOn}T${isTime(due.dueTime) ? due.dueTime : DEFAULT_DUE_TIME}`, validZone(due.dueTz ?? undefined));
  return Number.isNaN(at.getTime()) ? null : new Date(at.getTime() - before * 60_000);
}

export function remindLabel(before: number): string {
  if (before === 0) return "When it's due";
  const [n, unit] = before % 10_080 === 0 ? [before / 10_080, "week"] : before % 1440 === 0 ? [before / 1440, "day"] : before % 60 === 0 ? [before / 60, "hour"] : [before, "minute"];
  return `${n} ${unit}${n === 1 ? "" : "s"} before`;
}
