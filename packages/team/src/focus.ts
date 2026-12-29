/** Working on one task for a set time. Pure: shared by the server and the browser. */

/** Lengths offered, in minutes. */
export const FOCUS_MINUTES = [15, 25, 50] as const;
export const FOCUS_DEFAULT = 25;
export const FOCUS_MOST = 180;
/** A break after it: short, or longer after a long one. */
export const breakAfter = (minutes: number): number => (minutes >= 50 ? 10 : 5);

export interface FocusSpan {
  startedAt: Date;
  minutes: number;
  /** Null while it's going, or when nobody was there to see its time run out. */
  endedAt: Date | null;
}
const planned = (f: FocusSpan) => f.startedAt.getTime() + f.minutes * 60_000;

/** When a session ended, or null if it's still going. It never lasts longer than it was meant to. */
export function focusEnd(f: FocusSpan, now: Date): Date | null {
  const end = Math.min(f.endedAt?.getTime() ?? Infinity, planned(f));
  return end <= now.getTime() ? new Date(end) : null;
}
/** Whole seconds left, never less than none. */
export const focusLeft = (f: FocusSpan, now: Date): number => (focusEnd(f, now) ? 0 : Math.max(0, Math.ceil((planned(f) - now.getTime()) / 1000)));
/** Whole minutes spent, once it's over or so far. */
export const focusSpent = (f: FocusSpan, now: Date): number => Math.max(0, Math.floor(((focusEnd(f, now) ?? now).getTime() - f.startedAt.getTime()) / 60_000));
