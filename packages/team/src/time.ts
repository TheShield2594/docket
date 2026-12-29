/** Wall-clock time in a time zone. Days are `YYYY-MM-DD` and times `YYYY-MM-DDTHH:MM` strings. */
import type { Clock } from "@platform/auth";

export const DAY = 86_400_000;

export function validZone(tz: string | undefined): string {
  if (!tz) return "UTC";
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: tz }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/** Making one of these is slow, and a repeating event needs hundreds of answers. */
const formats = new Map<string, Intl.DateTimeFormat>();

/** What a clock in `tz` shows at `at`, as if it were UTC, in milliseconds. */
export function wallClock(at: number, tz: string): number {
  let f = formats.get(tz);
  if (!f) formats.set(tz, (f = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" })));
  const p = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return Date.parse(`${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}:${p.second}Z`);
}

export const offsetAt = (at: number, tz: string): number => wallClock(at, tz) - Math.floor(at / 1000) * 1000;

/**
 * The moment a clock in `tz` shows `wall`. When clocks go back a time happens
 * twice, and this is the first. When they go forward a time is skipped, and this
 * is as long after the change as it would have been: 02:30 becomes 03:30.
 */
export function fromWallClock(wall: number, tz: string): number {
  const before = wall - offsetAt(wall - DAY, tz);
  const after = wall - offsetAt(wall + DAY, tz);
  const real = [before, after].filter((x) => wallClock(x, tz) === wall);
  return real.length ? Math.min(...real) : before;
}

export const dayOf = (d: Date, tz: string): string => new Date(wallClock(d.getTime(), tz)).toISOString().slice(0, 10);

/** For `<input type="datetime-local">`. */
export const localInput = (d: Date, tz: string): string => new Date(wallClock(d.getTime(), tz)).toISOString().slice(0, 16);

/** A time such as `13:30` the way someone wants to read it: 1:30 PM on a 12-hour clock. */
export function sayTime(hhmm: string, clock: Clock): string {
  if (clock === "24") return hhmm;
  const [h, m] = hhmm.split(":") as [string, string];
  return `${Number(h) % 12 || 12}:${m} ${Number(h) % 24 < 12 ? "AM" : "PM"}`;
}
/** What a clock in `tz` shows at `d`, to read. */
export const timeOnly = (d: Date, tz: string, clock: Clock): string => sayTime(localInput(d, tz).slice(11), clock);

/** The moment a wall-clock time such as `2026-12-23T09:30` happens in `tz`. */
export function fromLocal(value: string, tz: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)) return new Date(NaN);
  const wall = Date.parse(`${value}:00Z`);
  return new Date(Number.isNaN(wall) ? NaN : fromWallClock(wall, tz));
}

export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
