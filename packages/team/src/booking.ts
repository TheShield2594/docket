/**
 * Which times someone outside can book: hours people set for themselves, less
 * what's in their calendars. Pure, so the server decides the same way when
 * it offers a time and when it's taken.
 */
import type { Clock } from "@platform/auth";
import { addDays, dayOf, DAY, fromLocal, fromWallClock, localInput, sayTime, wallClock } from "./time";

const MINUTE = 60_000;
export const BOOKING_LIMITS = { durations: 5, minMinutes: 5, maxMinutes: 480, ranges: 6, buffer: 240, noticeHours: 24 * 30, daysAhead: 180, hosts: 20, span: 42, name: 80, note: 1000, intro: 2000, special: 60, questions: 8, question: 200, answer: 1000, perDay: 50 } as const;
export const BOOKING_MODES = { one: "With me", any: "With whoever is free, in turn", all: "With all of us together" } as const;
export type BookingMode = keyof typeof BOOKING_MODES;

/** From and to, in minutes after midnight. */
export type Range = [number, number];
/** The hours of each weekday, Monday first. */
export type WeekHours = Range[][];
export const OFFICE_HOURS: WeekHours = [0, 1, 2, 3, 4, 5, 6].map((d) => (d < 5 ? [[9 * 60, 17 * 60]] : []));

/** Hours for single days, such as `2027-05-04`, in place of the weekday's. An empty list is a day off. */
export type SpecialHours = Record<string, Range[]>;
export interface BookingQuestion {
  question: string;
  needed: boolean;
}

export interface Busy {
  start: number;
  end: number;
}
export interface HostHours {
  id: string;
  tz: string;
  hours: WeekHours;
  special?: SpecialHours | undefined;
  /** Minutes kept free before and after each booking. */
  before: number;
  after: number;
  noticeHours: number;
  busy: Busy[];
}

/** Minutes after midnight, and whether it was said with AM or PM. */
const at = (text: string): { n: number; half: boolean } | null => {
  const m = /^(\d{1,2})(?:[:.](\d{2}))?\s*([ap]m)?$/i.exec(text.trim());
  // Only "9 AM" can go without minutes.
  if (!m || (!m[2] && !m[3])) return null;
  const [h, min] = [Number(m[1]), Number(m[2] ?? 0)];
  if (min > 59 || (m[3] && (h < 1 || h > 12))) return null;
  const n = (m[3] ? (h % 12) + (/^p/i.test(m[3]) ? 12 : 0) : h) * 60 + min;
  return n <= 1440 ? { n, half: !!m[3] } : null;
};
const hhmm = (minutes: number): string => `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
/** Reads one day's hours, such as `09:00-12:30, 13:30-17:00` or `9:00 AM-12:30 PM`. Null when it makes no sense. */
export function readHours(text: string): Range[] | null {
  if (!text.trim()) return [];
  const out: Range[] = [];
  for (const part of text.split(",")) {
    const [a, b, ...more] = part.split(/[-–]/).map(at);
    // In "1:00-5:00 PM" the first could be either half of the day.
    if (!a || !b || more.length || a.half !== b.half) return null;
    // 12:00 AM as an end is the end of the day.
    const [from, to] = [a.n, b.half && b.n === 0 ? 1440 : b.n];
    if (from >= to) return null;
    out.push([from, to]);
  }
  out.sort((a, b) => a[0] - b[0]);
  return out.length <= BOOKING_LIMITS.ranges && out.every((r, i) => i === 0 || out[i - 1]![1] <= r[0]) ? out : null;
}
/** Reads days with hours of their own, one on each line: `2027-05-04 10:00-12:00`, or `2027-05-05 off`. Null when it makes no sense. */
export function readSpecial(text: string): SpecialHours | null {
  const out: SpecialHours = {};
  for (const line of text.split("\n").map((l) => l.trim()).filter(Boolean)) {
    const m = /^(\d{4}-\d{2}-\d{2})(?:\s+(.*))?$/.exec(line);
    const day = m && new Date(`${m[1]}T00:00:00Z`);
    if (!m || Number.isNaN(day!.getTime()) || day!.toISOString().slice(0, 10) !== m[1] || out[m[1]!]) return null;
    const hours = !m[2] || /^off$/i.test(m[2]) ? [] : readHours(m[2]);
    if (!hours) return null;
    out[m[1]!] = hours;
  }
  return Object.keys(out).length <= BOOKING_LIMITS.special ? out : null;
}
export const showSpecial = (s: SpecialHours, clock: Clock): string => Object.keys(s).sort().map((d) => `${d} ${s[d]!.length ? showHours(s[d]!, clock) : "off"}`).join("\n");
export const showHours = (ranges: Range[], clock: Clock): string => ranges.map(([a, b]) => `${sayTime(hhmm(a), clock)}-${sayTime(hhmm(b), clock)}`).join(", ");

/** Whether a host could take this time: in their hours, far enough off, and clear of everything else with room around it. */
export function isFree(h: HostHours, start: number, end: number, now: number): boolean {
  if (start < now + h.noticeHours * 60 * MINUTE) return false;
  const [a, b] = [wallClock(start, h.tz), wallClock(end, h.tz)];
  const midnight = Math.floor(a / DAY) * DAY;
  // 1 January 1970 was a Thursday.
  const hours = h.special?.[new Date(midnight).toISOString().slice(0, 10)] ?? h.hours[(Math.floor(a / DAY) + 3) % 7];
  if (!hours?.some(([from, to]) => a >= midnight + from * MINUTE && b <= midnight + to * MINUTE)) return false;
  const [from, to] = [start - h.before * MINUTE, end + h.after * MINUTE];
  return !h.busy.some((x) => x.start < to && x.end > from);
}

/** Every time to offer that starts on these days, by the page's clock. They start on the hour, half hour, or for short ones every quarter. */
export function openStarts(o: { hosts: HostHours[]; mode: BookingMode; minutes: number; tz: string; from: string; days: number; now: number }): Date[] {
  const step = o.minutes <= 15 ? 15 : 30;
  const seen = new Set<number>();
  if (!o.hosts.length) return [];
  for (let d = 0; d < o.days; d++) {
    const midnight = Date.parse(`${addDays(o.from, d)}T00:00:00Z`);
    for (let m = 0; m < 1440; m += step) {
      const start = fromWallClock(midnight + m * MINUTE, o.tz);
      const end = start + o.minutes * MINUTE;
      const free = (h: HostHours) => isFree(h, start, end, o.now);
      if (o.mode === "all" ? o.hosts.every(free) : o.hosts.some(free)) seen.add(start);
    }
  }
  return [...seen].sort((a, b) => a - b).map((t) => new Date(t));
}

/** Times that follow on from each other, joined into stretches: half-hour starts from 09:00 to 11:30 are 09:00 to 12:00. */
export function stretches(starts: Date[], minutes: number): { start: Date; end: Date }[] {
  const out: { start: Date; end: Date }[] = [];
  for (const s of starts) {
    const [last, end] = [out.at(-1), new Date(s.getTime() + minutes * MINUTE)];
    if (last && s <= last.end) last.end = end;
    else out.push({ start: s, end });
  }
  return out;
}

/** The same stretches cut at each midnight in `tz`. A part that goes on to the end of its day has 24:00 as its end. */
export function byDay(all: { start: Date; end: Date }[], tz: string): Map<string, [string, string][]> {
  const out = new Map<string, [string, string][]>();
  for (const { start, end } of all)
    for (let from = start; from < end; ) {
      const day = dayOf(from, tz);
      const midnight = fromLocal(`${addDays(day, 1)}T00:00`, tz);
      out.set(day, [...(out.get(day) ?? []), [localInput(from, tz).slice(11), end < midnight ? localInput(end, tz).slice(11) : "24:00"]]);
      from = end < midnight ? end : midnight;
    }
  return out;
}

/** A day that's in range to be asked for, from today to as far ahead as the page goes. */
export function clampDays(from: string, days: number, o: { tz: string; now: Date; daysAhead: number }): { from: string; days: number } {
  const first = dayOf(o.now, o.tz);
  const last = addDays(first, o.daysAhead);
  const start = from < first ? first : from;
  if (start > last) return { from: start, days: 0 };
  const left = Math.round((Date.parse(last) - Date.parse(start)) / DAY) + 1;
  return { from: start, days: Math.max(0, Math.min(days, left, BOOKING_LIMITS.span)) };
}
