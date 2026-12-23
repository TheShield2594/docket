/**
 * Repeating events. What's stored is an iCalendar rule (RFC 5545), and each time
 * is worked out on the clock of the event's own time zone, so a weekly 10:00
 * stays at 10:00 when the clocks change.
 */
import { DAY, dayOf, fromLocal, fromWallClock, wallClock } from "./time";

export const FREQUENCIES = ["daily", "weekly", "monthly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export interface Repeat {
  freq: Frequency;
  /** Every one, every second, and so on. */
  every: number;
  /** One of these two says when it stops. */
  count?: number | undefined;
  /** The last day it can happen, in the event's time zone. */
  until?: string | undefined;
}

export const MAX_TIMES = 730;
const MAX_YEARS = 50;

/** `20261223T093000Z` */
export const stamp = (d: Date): string => d.toISOString().replace(/\.\d+|[-:]/g, "");

export function toRule(r: Repeat, tz: string): string {
  const end = r.until ? `UNTIL=${stamp(fromLocal(`${r.until}T23:59`, tz))}` : `COUNT=${r.count}`;
  return `FREQ=${r.freq.toUpperCase()}${r.every > 1 ? `;INTERVAL=${r.every}` : ""};${end}`;
}

function parse(rule: string) {
  const p = Object.fromEntries(rule.split(";").map((x) => x.split("=") as [string, string]));
  const u = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(p.UNTIL ?? "");
  return { freq: p.FREQ!.toLowerCase() as Frequency, every: Number(p.INTERVAL ?? 1), count: p.COUNT ? Number(p.COUNT) : undefined, until: u ? Date.UTC(+u[1]!, +u[2]! - 1, +u[3]!, +u[4]!, +u[5]!, +u[6]!) : undefined };
}

export function fromRule(rule: string, tz: string): Repeat {
  const { until, ...r } = parse(rule);
  return { ...r, until: until === undefined ? undefined : dayOf(new Date(until), tz) };
}

/** Every start, as wall-clock milliseconds, before the rule's end is applied. */
function* walls(first: number, freq: Frequency, every: number): Generator<number> {
  const d = new Date(first);
  for (let n = 0; ; n++) {
    if (freq !== "monthly") yield first + n * every * (freq === "daily" ? 1 : 7) * DAY;
    else {
      const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n * every, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
      // The 31st: months without one are skipped, as calendars everywhere do.
      if (new Date(at).getUTCDate() === d.getUTCDate()) yield at;
    }
  }
}

/** When it starts each time, with what the rule means the clock to show: not the same when clocks go forward over it. */
export function wallTimes(start: Date, tz: string, rule: string, from = -Infinity, to = Infinity): { at: Date; wall: number }[] {
  const { freq, every, count = MAX_TIMES, until = Infinity } = parse(rule);
  const first = wallClock(start.getTime(), tz);
  const last = Math.min(until, to, start.getTime() + MAX_YEARS * 366 * DAY);
  const out: { at: Date; wall: number }[] = [];
  let n = 0;
  for (const wall of walls(first, freq, every)) {
    // No clock is a full day away from UTC, so this can skip the exact answer.
    if (n >= Math.min(count, MAX_TIMES) || wall > last + DAY) break;
    n++;
    if (wall < from - DAY) continue;
    const at = fromWallClock(wall, tz);
    if (at >= from && at <= last) out.push({ at: new Date(at), wall });
  }
  return out;
}
/** When it starts each time, in order, limited to times that could matter between `from` and `to`. */
export const times = (start: Date, tz: string, rule: string, from?: number, to?: number): Date[] => wallTimes(start, tz, rule, from, to).map((x) => x.at);

/** What's wrong with it, or null. */
export function repeatProblem(start: Date, tz: string, r: Repeat): string | null {
  if (!FREQUENCIES.includes(r.freq)) return "Choose how often it repeats.";
  if (!Number.isInteger(r.every) || r.every < 1 || r.every > 99) return "“Every” should be a whole number from 1 to 99.";
  if ((r.count === undefined) === (r.until === undefined)) return "Say when it stops repeating: a last day, or a number of times.";
  if (r.count !== undefined && (!Number.isInteger(r.count) || r.count < 1 || r.count > MAX_TIMES)) return `It can repeat from 1 to ${MAX_TIMES} times.`;
  if (r.until !== undefined) {
    if (Number.isNaN(fromLocal(`${r.until}T00:00`, tz).getTime())) return "Choose the last day it repeats.";
    if (r.until < dayOf(start, tz)) return "The last day has to be on or after the day it starts.";
  }
  const all = times(start, tz, toRule(r, tz));
  if (r.count !== undefined && all.length < r.count) return `It can repeat for up to ${MAX_YEARS} years.`;
  const end = r.until && fromLocal(`${r.until}T23:59`, tz).getTime();
  if (end && end > start.getTime() + MAX_YEARS * 366 * DAY) return `It can repeat for up to ${MAX_YEARS} years.`;
  // One more than the limit would fit before the last day.
  if (end && all.length === MAX_TIMES && times(all.at(-1)!, tz, toRule({ ...r, count: 2, until: undefined }, tz)).at(-1)!.getTime() <= end) return `It can repeat up to ${MAX_TIMES} times. Choose an earlier last day.`;
  return null;
}

const UNIT = { daily: "day", weekly: "week", monthly: "month" };
/** "Every 2 weeks on Monday, until 3 March 2027" */
export function describeRule(rule: string, start: Date, tz: string): string {
  const r = fromRule(rule, tz);
  const say = (o: Intl.DateTimeFormatOptions, d: Date) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: tz }).format(d);
  const every = `Every ${r.every > 1 ? `${r.every} ${UNIT[r.freq]}s` : UNIT[r.freq]}`;
  const on = r.freq === "weekly" ? ` on ${say({ weekday: "long" }, start)}` : r.freq === "monthly" ? ` on day ${say({ day: "numeric" }, start)}` : "";
  const end = r.until ? `, until ${say({ day: "numeric", month: "long", year: "numeric" }, fromLocal(`${r.until}T12:00`, tz))}` : `, ${r.count === 1 ? "once" : `${r.count} times`}`;
  return every + on + end;
}
