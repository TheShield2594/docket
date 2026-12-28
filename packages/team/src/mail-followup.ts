/** "Remind me if no reply" follow-ups: when to bring a conversation back, and when an answer settles it. Pure helpers. */
import { DAY, fromLocal } from "./time";

export const FOLLOW_UP_PRESETS = [
  { id: "1d", label: "In 1 day", days: 1 },
  { id: "2d", label: "In 2 days", days: 2 },
  { id: "3d", label: "In 3 days", days: 3 },
  { id: "1w", label: "In 1 week", days: 7 },
] as const;

/** How far ahead a follow-up may be set. */
const MAX_FOLLOW_UP_AHEAD_MS = 366 * DAY;

/** When a follow-up preset falls, as a moment from `now`. Null if `choice` isn't a preset. */
export function followUpAt(choice: string, now = new Date()): Date | null {
  const preset = FOLLOW_UP_PRESETS.find((p) => p.id === choice);
  return preset ? new Date(now.getTime() + preset.days * DAY) : null;
}

/** Why a follow-up time can't be used, or null when it can. */
export function followUpError(at: Date, now = new Date()): string | null {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return "Choose a date and time to be reminded.";
  if (at.getTime() <= now.getTime()) return "Choose a time in the future.";
  if (at.getTime() > now.getTime() + MAX_FOLLOW_UP_AHEAD_MS) return "Choose a time within the next year.";
  return null;
}

export interface ResolvedFollowUp {
  at: Date | null;
  error: string | null;
}

/** Reads a follow-up preset or custom local/ISO time. No preset or time means none. */
export function resolveFollowUp(input: { preset?: string | null | undefined; at?: string | Date | null | undefined }, tz: string, now = new Date()): ResolvedFollowUp {
  const preset = (input.preset ?? "").trim();
  if (preset && preset !== "custom") {
    const at = followUpAt(preset, now);
    if (!at) return { at: null, error: "Choose when to be reminded." };
    const error = followUpError(at, now);
    return { at: error ? null : at, error };
  }
  const value = input.at;
  const hasAt = typeof value === "string" ? value.trim() !== "" : value instanceof Date;
  if (!preset && !hasAt) return { at: null, error: null };
  if (!hasAt) return { at: null, error: "Choose a date and time to be reminded." };
  const raw = typeof value === "string" ? value.trim() : "";
  const at = value instanceof Date ? value : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? fromLocal(raw, tz) : new Date(raw);
  const error = followUpError(at, now);
  return { at: error ? null : at, error };
}

/** Whether a follow-up has come due and should surface the thread. */
export function isFollowUpDue(remindIfNoReplyAt: Date | null | undefined, now = new Date()): boolean {
  return !!remindIfNoReplyAt && remindIfNoReplyAt.getTime() <= now.getTime();
}

export interface FollowUpState {
  remindIfNoReplyAt: Date | null;
  remindIfNoReplySetAt: Date | null;
}

/**
 * What an arriving message does to a thread's follow-up: an inbound reply clears it,
 * while our own outgoing copy leaves it as it is. Null means nothing to change.
 */
export function followUpAfterReply(state: FollowUpState, inbound: boolean): FollowUpState | null {
  if (!inbound) return null;
  if (state.remindIfNoReplyAt === null && state.remindIfNoReplySetAt === null) return null;
  return { remindIfNoReplyAt: null, remindIfNoReplySetAt: null };
}
