/** Dates in a person's own time zone. Days are `YYYY-MM-DD` strings. */

export function validZone(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

function parts(d: Date, tz: string): Record<string, string> {
  const f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  return Object.fromEntries(f.formatToParts(d).map((p) => [p.type, p.value]));
}

export function dayOf(d: Date, tz: string): string {
  const p = parts(d, tz);
  return `${p.year}-${p.month}-${p.day}`;
}

/** For `<input type="datetime-local">`. */
export function localInput(d: Date, tz: string): string {
  const p = parts(d, tz);
  return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

/** The moment a wall-clock time such as `2026-12-23T09:30` happens in `tz`. */
export function fromLocal(value: string, tz: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return new Date(NaN);
  const wanted = Date.parse(`${value}:00Z`);
  const offset = (at: number) => {
    const p = parts(new Date(at), tz);
    return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`) - at;
  };
  // Twice, because the first guess can land on the other side of a clock change.
  const guess = wanted - offset(wanted);
  return new Date(wanted - offset(guess));
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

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
export const timeOnly = fmt({ hour: "2-digit", minute: "2-digit" });
export const fullDate = fmt({ weekday: "short", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const shortDay = fmt({ day: "numeric", month: "short" });
const longDay = fmt({ day: "numeric", month: "short", year: "numeric" });

/** A time today, otherwise a date. */
export function brief(d: Date, tz: string, now = new Date()): string {
  if (dayOf(d, tz) === dayOf(now, tz)) return timeOnly(d, tz);
  return dayOf(d, tz).slice(0, 4) === dayOf(now, tz).slice(0, 4) ? shortDay(d, tz) : longDay(d, tz);
}

/** A calendar day such as a due date, which has no time zone. */
export const dayLabel = (day: string): string => shortDay(new Date(`${day}T12:00:00Z`), "UTC");
