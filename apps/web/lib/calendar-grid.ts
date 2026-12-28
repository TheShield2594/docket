/** Where things go in a calendar with hours down the side, and what dragging them means. Times are by the clock in `tz`. */
import type { CalendarColour } from "@platform/team/calendar";
import { addDays, DAY, dayOf, fromWallClock, wallClock } from "@platform/team/time";

const MINUTE = 60_000;
export const VIEWS = { day: "Day", three: "3 days", week: "Week", month: "Month", agenda: "Agenda" } as const;
export type View = keyof typeof VIEWS;
export const isView = (x: string | undefined): x is View => x !== undefined && Object.hasOwn(VIEWS, x);
/** Dragging goes by quarters of an hour. */
export const SNAP = 15;
/** Shorter ones are drawn this long, so there's something to read and to click. */
const LEAST = 25;

export interface GridEvent {
  id: string;
  /** For a time of a repeating event, when it starts. */
  at: string | null;
  href: string;
  title: string;
  location: string;
  starts: string;
  ends: string;
  allDay: boolean;
  isMine: boolean;
  isPrivate: boolean;
  declined: boolean;
  /** Asked, and hasn't answered. */
  unanswered: boolean;
  colour?: CalendarColour | undefined;
  canMove: boolean;
  /** To another day in the month. All-day events too. */
  canMoveDay: boolean;
  category: string;
  /** The team calendar it's in. */
  calendar?: string | undefined;
  /** People outside are told when it changes. */
  told: boolean;
}

/** The days a view shows, from the one asked for. */
export function daysOf(view: View, day: string): string[] {
  const weekday = (new Date(`${day}T00:00:00Z`).getUTCDay() + 6) % 7;
  const [from, n] = view === "week" ? [addDays(day, -weekday), 7] : view === "three" ? [day, 3] : view === "agenda" ? [day, 30] : [day, 1];
  return Array.from({ length: n }, (_, i) => addDays(from, i));
}

/** Whether any of it is on that day. An event that ends at midnight isn't on the next one. */
export function isOn(e: Pick<GridEvent, "starts" | "ends" | "allDay">, day: string, tz: string): boolean {
  const zone = e.allDay ? "UTC" : tz;
  return dayOf(new Date(e.starts), zone) <= day && dayOf(new Date(Date.parse(e.ends) - 1), zone) >= day;
}

export interface Placed<T> {
  event: T;
  /** Minutes after midnight. */
  from: number;
  to: number;
  /** Which of how many side by side. */
  lane: number;
  lanes: number;
}

/** Puts a day's events side by side where they overlap. */
export function place<T extends Pick<GridEvent, "starts" | "ends" | "allDay">>(events: T[], day: string, tz: string): Placed<T>[] {
  const midnight = Date.parse(`${day}T00:00:00Z`);
  const minute = (iso: string) => Math.max(0, Math.min(1440, (wallClock(Date.parse(iso), tz) - midnight) / MINUTE));
  const all = events
    .filter((e) => !e.allDay && isOn(e, day, tz))
    .map((event): Placed<T> => {
      const from = Math.min(minute(event.starts), 1440 - LEAST);
      // On the night the clocks go back, something can end before it starts by the clock.
      return { event, from, to: Math.max(minute(event.ends), from + LEAST), lane: 0, lanes: 1 };
    })
    .sort((a, b) => a.from - b.from || b.to - a.to);
  let group: Placed<T>[] = [];
  let until = 0;
  const close = () => {
    const lanes = Math.max(0, ...group.map((p) => p.lane)) + 1;
    for (const p of group) p.lanes = lanes;
    group = [];
  };
  for (const p of all) {
    if (group.length && p.from >= until) close();
    until = group.length ? Math.max(until, p.to) : p.to;
    const taken = new Set(group.filter((o) => o.to > p.from).map((o) => o.lane));
    while (taken.has(p.lane)) p.lane++;
    group.push(p);
  }
  close();
  return all;
}

export const snap = (minutes: number): number => Math.round(minutes / SNAP) * SNAP;
/** The moment a clock shows so many minutes after midnight on that day. */
export const moment = (day: string, minutes: number, tz: string): Date => new Date(fromWallClock(Date.parse(`${day}T00:00:00Z`) + minutes * MINUTE, tz));

/** The moment a clock shows `wall`. When clocks go back a time happens twice, and this is the second one if `was` is too. */
function near(wall: number, tz: string, was: number): number {
  const first = fromWallClock(wall, tz);
  const second = first + was - fromWallClock(wallClock(was, tz), tz);
  return wallClock(second, tz) === wall ? second : first;
}

/** The new times of an event dragged some days and minutes away. It stays as long as it was, and doesn't start on another day than it was dropped on. */
export function moved(e: Pick<GridEvent, "starts" | "ends">, days: number, minutes: number, tz: string): { starts: string; ends: string } {
  const wall = wallClock(Date.parse(e.starts), tz);
  const midnight = Math.floor(wall / DAY) * DAY;
  const was = (wall - midnight) / MINUTE;
  const at = minutes ? Math.max(0, Math.min(1440 - SNAP, was + minutes)) : was;
  const start = near(midnight + days * DAY + at * MINUTE, tz, Date.parse(e.starts));
  return { starts: new Date(start).toISOString(), ends: new Date(start + Date.parse(e.ends) - Date.parse(e.starts)).toISOString() };
}
/** The new times of an event dragged from one day of a month to another. It keeps its time by the clock. */
export function daysMoved(e: Pick<GridEvent, "starts" | "ends" | "allDay">, from: string, to: string, tz: string): { starts: string; ends: string } {
  return moved(e, Math.round((Date.parse(to) - Date.parse(from)) / DAY), 0, e.allDay ? "UTC" : tz);
}
/** The new end of an event dragged by its lower edge. */
export function stretched(e: Pick<GridEvent, "starts" | "ends">, minutes: number, tz: string): { starts: string; ends: string } {
  const end = near(wallClock(Date.parse(e.ends), tz) + minutes * MINUTE, tz, Date.parse(e.ends));
  return { starts: e.starts, ends: new Date(Math.max(end, Date.parse(e.starts) + SNAP * MINUTE)).toISOString() };
}
/** What was drawn between two points of a day. Just a click is an hour. */
export function drawn(a: number, b: number): [number, number] {
  const from = Math.max(0, Math.min(1440 - SNAP, Math.floor(Math.min(a, b) / SNAP) * SNAP));
  const to = Math.min(1440, Math.ceil(Math.max(a, b) / SNAP) * SNAP);
  return Math.abs(a - b) < SNAP / 2 ? [Math.floor(from / 30) * 30, Math.min(1440, Math.floor(from / 30) * 30 + 60)] : [from, Math.max(to, from + SNAP)];
}
