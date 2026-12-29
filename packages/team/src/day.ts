/**
 * One person's plan for a day: what they mean to do, in the order they mean to do
 * it, whatever its due date says. Days are `YYYY-MM-DD` on that person's own clock.
 * No server imports, so the rules can be tested without a database.
 */
import { DAY, wallClock } from "./time";

export const PLAN_KINDS = ["task", "event"] as const;
export type PlanKind = (typeof PLAN_KINDS)[number];
export interface Planned {
  kind: PlanKind;
  id: string;
  /** The day it's planned for. */
  on: string;
  position: number;
  /** Kept for the end of the day. */
  evening: boolean;
}
export const planKey = (p: { kind: string; id: string }): string => `${p.kind}:${p.id}`;
export function readKey(key: string): { kind: PlanKind; id: string } | null {
  const at = key.indexOf(":");
  const [kind, id] = [key.slice(0, at), key.slice(at + 1)];
  return (PLAN_KINDS as readonly string[]).includes(kind) && id ? { kind: kind as PlanKind, id } : null;
}

const inOrder = (a: Planned, b: Planned) => a.position - b.position || planKey(a).localeCompare(planKey(b));

/** What's planned for a day, in order, and what's kept for its evening. */
export function planFor<T extends Planned>(all: readonly T[], day: string): { day: T[]; evening: T[] } {
  const on = all.filter((p) => p.on === day).sort(inOrder);
  return { day: on.filter((p) => !p.evening), evening: on.filter((p) => p.evening) };
}

/**
 * What was planned for an earlier day and not finished, the oldest first. An event
 * that's gone by is over, so only tasks are left over.
 */
export function leftOver<T extends Planned & { done: boolean }>(all: readonly T[], today: string): T[] {
  return all.filter((p) => p.kind === "task" && !p.done && p.on < today).sort((a, b) => a.on.localeCompare(b.on) || Number(a.evening) - Number(b.evening) || inOrder(a, b));
}

/** The keys of a day's plan, in order. */
export interface PlanOrder {
  day: string[];
  evening: string[];
}
/** The order after one thing is put before another, or at the end of its part of the day. */
export function placed(order: PlanOrder, key: string, to: { evening: boolean; before?: string | null | undefined }): PlanOrder {
  // Dropped on itself, it stays where it is.
  if (to.before === key) return order;
  const without = { day: order.day.filter((k) => k !== key), evening: order.evening.filter((k) => k !== key) };
  const part = to.evening ? without.evening : without.day;
  const at = to.before ? part.indexOf(to.before) : -1;
  part.splice(at < 0 ? part.length : at, 0, key);
  return without;
}
/** One place up or down, over the line between the day and its evening too. */
export function stepped(order: PlanOrder, key: string, by: 1 | -1): PlanOrder {
  const evening = order.evening.includes(key);
  const part = evening ? order.evening : order.day;
  const at = part.indexOf(key);
  if (at < 0) return order;
  if (by === 1) {
    if (at < part.length - 1) return placed(order, key, { evening, before: part[at + 2] ?? null });
    return evening ? order : placed(order, key, { evening: true, before: order.evening[0] ?? null });
  }
  if (at > 0) return placed(order, key, { evening, before: part[at - 1] });
  return evening ? placed(order, key, { evening: false }) : order;
}

/** Minutes after midnight when the evening starts. */
export const EVENING = 17 * 60;
const minuteOf = (at: Date, tz: string): number => Math.floor((((wallClock(at.getTime(), tz) % DAY) + DAY) % DAY) / 60_000);
export const isEvening = (at: Date, tz: string): boolean => minuteOf(at, tz) >= EVENING;
/** Late enough in the day to ask how it went. */
export const isLate = (now: Date, tz: string): boolean => minuteOf(now, tz) >= 16 * 60;

/** Something new is for today unless it's due later. */
export const meantFor = (dueOn: string | null | undefined, today: string): string | null => (dueOn && dueOn > today ? null : today);

/** Whether a task's time block should move when it's dropped somewhere else. One from an earlier day is what happened then, so it stays. */
export const movesBlock = (block: { endsAt: Date }, now: Date, startOfDay: Date): boolean => block.endsAt > now || block.endsAt > startOfDay;

/** The first `minutes` with nothing in them, from the next quarter of an hour on and over by `until`. */
export function nextFree(busy: readonly { startsAt: Date; endsAt: Date }[], now: Date, until: Date, minutes = 60): { startsAt: Date; endsAt: Date } | null {
  const quarter = 15 * 60_000;
  let from = Math.ceil(now.getTime() / quarter) * quarter;
  for (const b of [...busy].sort((x, y) => x.startsAt.getTime() - y.startsAt.getTime())) {
    if (b.endsAt.getTime() <= from) continue;
    if (b.startsAt.getTime() >= from + minutes * 60_000) break;
    from = Math.ceil(b.endsAt.getTime() / quarter) * quarter;
  }
  const endsAt = new Date(from + minutes * 60_000);
  return endsAt > until ? null : { startsAt: new Date(from), endsAt };
}

interface Meeting {
  startsAt: Date;
  endsAt: Date;
  allDay: boolean;
}
/** How many minutes before a meeting there's time to join it. */
export const JOINING = 15;
/** What's on now, unless the next is about to start, or else what comes next, and how many minutes until it starts. Zero or less once it has. */
export function nextUp<T extends Meeting>(events: readonly T[], now: Date): { event: T; minutes: number } | null {
  const left = events.filter((e) => !e.allDay && e.endsAt > now).sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
  const until = (e: T) => Math.ceil((e.startsAt.getTime() - now.getTime()) / 60_000);
  const event = left.find((e) => until(e) > 0 && until(e) <= JOINING) ?? left[0];
  return event ? { event, minutes: until(event) } : null;
}
/** How long until something, in words. */
export function untilText(minutes: number): string {
  if (minutes <= 0) return "now";
  const [h, m] = [Math.floor(minutes / 60), minutes % 60];
  return `in ${[h && `${h} h`, m && `${m} min`].filter(Boolean).join(" ")}`;
}
