/**
 * Repeating events. What's stored is an iCalendar rule (RFC 5545), and each time
 * is worked out on the clock of the event's own time zone, so a weekly 10:00
 * stays at 10:00 when the clocks change.
 */
import { addDays, DAY, dayOf, fromLocal, fromWallClock, wallClock } from "./time";

export const FREQUENCIES = ["daily", "weekly", "monthly", "yearly"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export interface Repeat {
  freq: Frequency;
  /** Every one, every second, and so on. */
  every: number;
  /** One of these two says when it stops. Neither, and it goes on. */
  count?: number | undefined;
  /** The last day it can happen, in the event's time zone. */
  until?: string | undefined;
  /** Weekly, on more than the day it starts: Monday is 0. */
  days?: number[] | undefined;
  /** Monthly by weekday, taken from when it starts: "the third Thursday", or "the last Thursday". Otherwise by date. */
  on?: "weekday" | "last" | undefined;
}

export const MAX_TIMES = 730;
const MAX_YEARS = 50;
/** How far one that never stops is worked out. */
export const ENDLESS_YEARS = 10;
const CODES = ["MO", "TU", "WE", "TH", "FR", "SA", "SU"];
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** `20261223T093000Z` */
export const stamp = (d: Date): string => d.toISOString().replace(/\.\d+|[-:]/g, "");

/** Monday is 0. 1 January 1970 was a Thursday. */
const weekday = (wall: number): number => (((Math.floor(wall / DAY) + 3) % 7) + 7) % 7;
export const weekdayOf = (d: Date, tz: string): number => weekday(wallClock(d.getTime(), tz));
const nthOf = (wall: number) => Math.ceil(new Date(wall).getUTCDate() / 7);
const isLast = (wall: number) => new Date(wall + 7 * DAY).getUTCMonth() !== new Date(wall).getUTCMonth();

/** The third Thursday of a month, or with -1 the last, at the same time of day. Months count from January 1970. */
function nthWeekday(month: number, day: number, nth: number, time: number): number {
  const first = Date.UTC(1970, month, 1);
  if (nth > 0) return first + ((day - weekday(first) + 7) % 7) * DAY + (nth - 1) * 7 * DAY + time;
  const last = Date.UTC(1970, month + 1, 0);
  return last - ((weekday(last) - day + 7) % 7) * DAY + time;
}
const monthOf = (wall: number) => (new Date(wall).getUTCFullYear() - 1970) * 12 + new Date(wall).getUTCMonth();
const timeOf = (wall: number) => wall - Math.floor(wall / DAY) * DAY;

/** The rule to store. When it starts says which weekday of the month is meant. */
export function toRule(r: Repeat, tz: string, start?: Date): string {
  const end = r.until ? `;UNTIL=${stamp(fromLocal(`${r.until}T23:59`, tz))}` : r.count ? `;COUNT=${r.count}` : "";
  let by = "";
  if (r.freq === "weekly" && r.days?.length) by = `;BYDAY=${[...r.days].sort((a, b) => a - b).map((d) => CODES[d]).join(",")}`;
  else if (r.freq === "monthly" && r.on) {
    if (!start) throw new Error("When it starts is needed to say which weekday of the month.");
    const wall = wallClock(start.getTime(), tz);
    by = `;BYDAY=${r.on === "last" ? -1 : nthOf(wall)}${CODES[weekday(wall)]}`;
  }
  return `FREQ=${r.freq.toUpperCase()}${r.every > 1 ? `;INTERVAL=${r.every}` : ""}${by}${end}`;
}

function parse(rule: string) {
  const p = Object.fromEntries(rule.split(";").map((x) => x.split("=") as [string, string]));
  const u = /^(\d{4})(\d\d)(\d\d)T(\d\d)(\d\d)(\d\d)Z$/.exec(p.UNTIL ?? "");
  const by = (p.BYDAY ?? "").split(",").flatMap((x) => {
    const m = /^(-?\d)?([A-Z]{2})$/.exec(x);
    return m ? [{ nth: Number(m[1] ?? 0), day: CODES.indexOf(m[2]!) }] : [];
  });
  return { freq: p.FREQ!.toLowerCase() as Frequency, every: Number(p.INTERVAL ?? 1), count: p.COUNT ? Number(p.COUNT) : undefined, by, until: u ? Date.UTC(+u[1]!, +u[2]! - 1, +u[3]!, +u[4]!, +u[5]!, +u[6]!) : undefined };
}

export function fromRule(rule: string, tz: string): Repeat {
  const { until, by, freq, every, count } = parse(rule);
  return {
    freq,
    every,
    count,
    until: until === undefined ? undefined : dayOf(new Date(until), tz),
    ...(freq === "weekly" && by.length ? { days: by.map((b) => b.day) } : {}),
    ...(freq === "monthly" && by.length ? { on: by[0]!.nth < 0 ? ("last" as const) : ("weekday" as const) } : {}),
  };
}

/** Every start, as wall-clock milliseconds, before the rule's end is applied. */
function* walls(first: number, { freq, every, by }: ReturnType<typeof parse>): Generator<number> {
  const d = new Date(first);
  const monday = first - weekday(first) * DAY;
  for (let n = 0; ; n++) {
    if (freq === "daily") yield first + n * every * DAY;
    else if (freq === "weekly") {
      for (const day of by.length ? by.map((b) => b.day) : [weekday(first)]) {
        const at = monday + (n * every * 7 + day) * DAY;
        if (at >= first) yield at;
      }
    } else if (freq === "monthly" && by[0]) {
      const at = nthWeekday(monthOf(first) + n * every, by[0].day, by[0].nth, timeOf(first));
      if (at >= first) yield at;
    } else {
      const at = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n * every * (freq === "yearly" ? 12 : 1), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes());
      // The 31st: months without one are skipped, as calendars everywhere do. So are years without a 29 February.
      if (new Date(at).getUTCDate() === d.getUTCDate()) yield at;
    }
  }
}

/** When it starts each time, with what the rule means the clock to show: not the same when clocks go forward over it. */
export function wallTimes(start: Date, tz: string, rule: string, from = -Infinity, to = Infinity): { at: Date; wall: number }[] {
  const p = parse(rule);
  const { count, until } = p;
  const endless = count === undefined && until === undefined;
  const first = wallClock(start.getTime(), tz);
  const last = Math.min(until ?? Infinity, to, start.getTime() + (endless ? ENDLESS_YEARS : MAX_YEARS) * 366 * DAY);
  const most = endless ? Infinity : Math.min(count ?? MAX_TIMES, MAX_TIMES);
  const out: { at: Date; wall: number }[] = [];
  let n = 0;
  for (const wall of walls(first, p)) {
    // No clock is a full day away from UTC, so this can skip the exact answer.
    if (n >= most || wall > last + DAY) break;
    n++;
    if (wall < from - DAY) continue;
    const at = fromWallClock(wall, tz);
    if (at >= from && at <= last) out.push({ at: new Date(at), wall });
  }
  return out;
}
/** When it starts each time, in order, limited to times that could matter between `from` and `to`. */
export const times = (start: Date, tz: string, rule: string, from?: number, to?: number): Date[] => wallTimes(start, tz, rule, from, to).map((x) => x.at);

/** The first day on or after `start` that's one of its weekdays, at the same time. */
export function firstTime(start: Date, tz: string, r: Repeat): Date {
  if (r.freq !== "weekly" || !r.days?.length) return start;
  const wall = wallClock(start.getTime(), tz);
  const on = [0, 1, 2, 3, 4, 5, 6].find((n) => r.days!.includes((weekday(wall) + n) % 7));
  return on ? new Date(fromWallClock(wall + on * DAY, tz)) : start;
}

/**
 * Where each time of a monthly event by weekday goes when the one at `slot` is moved to `to`: from every
 * third Thursday to every third Friday, which isn't always the day after.
 */
export function monthlyShift(slot: Date, slotTz: string, to: Date, tz: string, on: "weekday" | "last"): (d: Date) => Date {
  const wall = wallClock(to.getTime(), tz);
  const months = monthOf(wall) - monthOf(wallClock(slot.getTime(), slotTz));
  return (d) => new Date(fromWallClock(nthWeekday(monthOf(wallClock(d.getTime(), slotTz)) + months, weekday(wall), on === "last" ? -1 : nthOf(wall), timeOf(wall)), tz));
}

/** What's wrong with it, or null. */
export function repeatProblem(start: Date, tz: string, r: Repeat): string | null {
  if (!FREQUENCIES.includes(r.freq)) return "Choose how often it repeats.";
  if (!Number.isInteger(r.every) || r.every < 1 || r.every > 99) return "“Every” should be a whole number from 1 to 99.";
  if (r.count !== undefined && r.until !== undefined) return "Say when it stops repeating once: a last day, or a number of times.";
  if (r.count !== undefined && (!Number.isInteger(r.count) || r.count < 1 || r.count > MAX_TIMES)) return `It can repeat from 1 to ${MAX_TIMES} times.`;
  if (r.days && (r.freq !== "weekly" || !r.days.length || new Set(r.days).size !== r.days.length || r.days.some((d) => !Number.isInteger(d) || d < 0 || d > 6))) return "Choose which days of the week it repeats on.";
  const wall = wallClock(start.getTime(), tz);
  if (r.days && !r.days.includes(weekday(wall))) return "It has to start on one of the days it repeats on.";
  if (r.on && r.freq !== "monthly") return "Only an event that repeats monthly can go by the weekday of the month.";
  if (r.on === "weekday" && nthOf(wall) > 4) return `Not every month has a fifth ${WEEKDAYS[weekday(wall)]}. Choose the last one of the month.`;
  if (r.on === "last" && !isLast(wall)) return `It has to start on the last ${WEEKDAYS[weekday(wall)]} of a month.`;
  if (r.until !== undefined) {
    if (Number.isNaN(fromLocal(`${r.until}T00:00`, tz).getTime())) return "Choose the last day it repeats.";
    if (r.until < dayOf(start, tz)) return "The last day has to be on or after the day it starts.";
  }
  if (r.count === undefined && r.until === undefined) return null;
  const all = times(start, tz, toRule(r, tz, start));
  if (r.count !== undefined && all.length < r.count) return `It can repeat for up to ${MAX_YEARS} years.`;
  const end = r.until && fromLocal(`${r.until}T23:59`, tz).getTime();
  if (end && end > start.getTime() + MAX_YEARS * 366 * DAY) return `It can repeat for up to ${MAX_YEARS} years.`;
  // One more than the limit would fit before the last day.
  if (end && all.length === MAX_TIMES && (times(all.at(-1)!, tz, toRule({ ...r, count: 2, until: undefined }, tz, start)).at(1)?.getTime() ?? Infinity) <= end) return `It can repeat up to ${MAX_TIMES} times. Choose an earlier last day.`;
  return null;
}

const UNIT = { daily: "day", weekly: "week", monthly: "month", yearly: "year" };
const NTH = ["", "first", "second", "third", "fourth"];
/** "Every 2 weeks on Monday, until 3 March 2027" */
export function describeRule(rule: string, start: Date, tz: string): string {
  const r = fromRule(rule, tz);
  const say = (o: Intl.DateTimeFormatOptions, d: Date) => new Intl.DateTimeFormat("en-GB", { ...o, timeZone: tz }).format(d);
  const every = `Every ${r.every > 1 ? `${r.every} ${UNIT[r.freq]}s` : UNIT[r.freq]}`;
  const wall = wallClock(start.getTime(), tz);
  const on =
    r.freq === "weekly"
      ? ` on ${new Intl.ListFormat("en-GB").format((r.days ?? [weekday(wall)]).map((d) => WEEKDAYS[d]!))}`
      : r.freq === "monthly"
        ? r.on
          ? ` on the ${r.on === "last" ? "last" : NTH[nthOf(wall)]} ${WEEKDAYS[weekday(wall)]}`
          : ` on day ${say({ day: "numeric" }, start)}`
        : r.freq === "yearly"
          ? ` on ${say({ day: "numeric", month: "long" }, start)}`
          : "";
  const end = r.until ? `, until ${say({ day: "numeric", month: "long", year: "numeric" }, fromLocal(`${r.until}T12:00`, tz))}` : r.count ? `, ${r.count === 1 ? "once" : `${r.count} times`}` : "";
  return every + on + end;
}
/** The same, before there's a rule. */
export const describeRepeat = (r: Repeat, start: Date, tz: string): string => describeRule(toRule(r, tz, start), start, tz);
/** The same repeat by the clock of another time zone, for a new event there that starts at that moment. It can be another day there already. */
export function rezone(r: Repeat, start: Date, from: string, to: string): Repeat {
  const by = Math.round((Date.parse(dayOf(start, to)) - Date.parse(dayOf(start, from))) / DAY);
  return { ...r, ...(r.days ? { days: r.days.map((d) => (d + by + 7) % 7).sort((a, b) => a - b) } : {}), ...(r.until ? { until: addDays(r.until, by) } : {}) };
}
