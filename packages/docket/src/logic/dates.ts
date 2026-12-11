/** Date helpers for `YYYY-MM-DD` strings. All arithmetic is on calendar dates, with no time zone. */

export interface CalendarDate {
  y: number;
  m: number;
  d: number;
}

/** A UTC Date for y-m-d. Unlike `Date.UTC`, years 0–99 aren't mapped to 1900–1999. */
function utc(y: number, m: number, d: number): Date {
  const t = new Date(0);
  t.setUTCFullYear(y, m - 1, d);
  return t;
}

function daysInMonth(y: number, m: number): number {
  return utc(y, m + 1, 0).getUTCDate();
}

export function parseDate(s: string): CalendarDate | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const date = { y: Number(m[1]), m: Number(m[2]), d: Number(m[3]) };
  if (date.m < 1 || date.m > 12 || date.d < 1 || date.d > daysInMonth(date.y, date.m)) return null;
  return date;
}

export function formatDate({ y, m, d }: CalendarDate): string {
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function toDayNumber({ y, m, d }: CalendarDate): number {
  return Math.round(utc(y, m, d).getTime() / 86_400_000);
}

/** Whole days from a to b (negative if b is earlier). */
export function daysBetween(a: CalendarDate, b: CalendarDate): number {
  return toDayNumber(b) - toDayNumber(a);
}

/** Whole years from a to b, as used for ages: the count only goes up on or after the anniversary. */
export function yearsBetween(a: CalendarDate, b: CalendarDate): number {
  if (toDayNumber(b) < toDayNumber(a)) return -yearsBetween(b, a);
  let years = b.y - a.y;
  if (b.m < a.m || (b.m === a.m && b.d < a.d)) years--;
  return years;
}

/** Adds days, months or years. Adding months clamps to the end of the month (Jan 31 + 1 month = Feb 28/29). */
export function addToDate(date: CalendarDate, amount: number, unit: "days" | "months" | "years"): CalendarDate {
  if (unit === "days") {
    const t = utc(date.y, date.m, date.d + amount);
    return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
  }
  const totalMonths = date.y * 12 + (date.m - 1) + (unit === "months" ? amount : amount * 12);
  const y = Math.floor(totalMonths / 12);
  const m = (totalMonths % 12 + 12) % 12 + 1;
  return { y, m, d: Math.min(date.d, daysInMonth(y, m)) };
}

/** Today's date in the given IANA time zone (or the runtime's zone if none). */
export function todayIn(timeZone: string | undefined, now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}
