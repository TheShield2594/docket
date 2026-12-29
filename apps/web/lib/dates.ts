/** Dates in a person's own time zone. Days are `YYYY-MM-DD` strings. */

import type { Clock } from "@platform/auth";
import { addDays, dayOf, timeOnly } from "@platform/team/time";

export { addDays, dayOf, fromLocal, localInput, sayTime, timeOnly, validZone } from "@platform/team/time";

/** The weeks (Monday first) that cover a month such as `2026-12`. */
export function monthWeeks(month: string): string[][] {
  const first = `${month}-01`;
  const weekday = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7;
  const weeks: string[][] = [];
  let day = addDays(first, -weekday);
  do {
    weeks.push(Array.from({ length: 7 }, (_, i) => addDays(day, i)));
    day = addDays(day, 7);
  } while (day.startsWith(month));
  return weeks;
}

export function addMonths(month: string, n: number): string {
  const [y, m] = month.split("-").map(Number) as [number, number];
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}

const fmt = (o: Intl.DateTimeFormatOptions) => (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: tz }).format(d);
const weekdayDate = fmt({ weekday: "short", day: "numeric", month: "short", year: "numeric" });
export const fullDate = (d: Date, tz: string, clock: Clock): string => `${weekdayDate(d, tz)}, ${timeOnly(d, tz, clock)}`;
const shortDay = fmt({ day: "numeric", month: "short" });
const longDay = fmt({ day: "numeric", month: "short", year: "numeric" });

/** A time today, otherwise a date. */
export function brief(d: Date, tz: string, clock: Clock, now = new Date()): string {
  if (dayOf(d, tz) === dayOf(now, tz)) return timeOnly(d, tz, clock);
  return dayOf(d, tz).slice(0, 4) === dayOf(now, tz).slice(0, 4) ? shortDay(d, tz) : longDay(d, tz);
}

/** A calendar day such as a due date, which has no time zone. */
export const dayLabel = (day: string): string => shortDay(new Date(`${day}T12:00:00Z`), "UTC");
