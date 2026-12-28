/** Scheduling outgoing mail, and the client-side grace window for sending it. Pure helpers, used on both sides. */
import { addDays, dayOf, fromLocal } from "./time";

export const SEND_LATER = [
  { id: "later", label: "Later today" },
  { id: "tomorrow", label: "Tomorrow morning" },
  { id: "week", label: "Next week" },
] as const;

const MORNING = "09:00";
/** How far ahead a message may be scheduled. */
const MAX_SEND_AHEAD_MS = 366 * 86_400_000;
/** How long a person has to take back a message sent straight away. */
export const UNDO_SEND_MS = 7_000;

/** When "later today", "tomorrow morning" and "next week" are, where this person is. Null if `choice` isn't one of them. */
export function sendLaterAt(choice: string, tz: string, now = new Date()): Date | null {
  const today = dayOf(now, tz);
  if (choice === "later") return new Date(now.getTime() + 3 * 3_600_000);
  if (choice === "tomorrow") return fromLocal(`${addDays(today, 1)}T${MORNING}`, tz);
  if (choice === "week") return fromLocal(`${addDays(today, 7 - ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7))}T${MORNING}`, tz);
  return null;
}

/** Why a time can't be scheduled, or null when it can. */
export function sendAtError(at: Date, now = new Date()): string | null {
  if (!(at instanceof Date) || Number.isNaN(at.getTime())) return "Choose a date and time to send it.";
  if (at.getTime() <= now.getTime()) return "Choose a time in the future.";
  if (at.getTime() > now.getTime() + MAX_SEND_AHEAD_MS) return "Choose a time within the next year.";
  return null;
}

export interface ResolvedSchedule {
  /** Null for a message to send now, or when there's an error. */
  sendAt: Date | null;
  error: string | null;
}

/** Reads a send-later preset or a custom local/ISO time, with a user-facing error when it isn't a valid time in the future. */
export function resolveSchedule(input: { preset?: string | null | undefined; at?: string | Date | null | undefined }, tz: string, now = new Date()): ResolvedSchedule {
  const preset = (input.preset ?? "").trim();
  if (preset && preset !== "custom") {
    const when = sendLaterAt(preset, tz, now);
    if (!when) return { sendAt: null, error: "Choose when to send it." };
    const error = sendAtError(when, now);
    return { sendAt: error ? null : when, error };
  }
  const value = input.at;
  const hasAt = typeof value === "string" ? value.trim() !== "" : value instanceof Date;
  if (!preset && !hasAt) return { sendAt: null, error: null };
  if (!hasAt) return { sendAt: null, error: "Choose a date and time to send it." };
  const raw = typeof value === "string" ? value.trim() : "";
  const when = value instanceof Date ? value : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(raw) ? fromLocal(raw, tz) : new Date(raw);
  const error = sendAtError(when, now);
  return { sendAt: error ? null : when, error };
}

/** Whether the outbox may send this message now. Unscheduled messages are always due. */
export function isSendDue(sendAt: Date | null | undefined, now = new Date()): boolean {
  return sendAt === null || sendAt === undefined || sendAt.getTime() <= now.getTime();
}

/** When the undo window for a send that starts now closes. */
export function undoDeadline(now = Date.now()): number {
  return now + UNDO_SEND_MS;
}

export interface UndoState {
  remainingMs: number;
  /** Whole seconds left, rounded up for the label. */
  remainingSeconds: number;
  /** The part of the window left, from 1 down to 0. */
  fraction: number;
  expired: boolean;
}

/** The countdown bar's state at any moment while a send can still be undone. */
export function undoWindow(deadline: number, now = Date.now()): UndoState {
  const remainingMs = Math.max(0, deadline - now);
  return {
    remainingMs,
    remainingSeconds: Math.ceil(remainingMs / 1000),
    fraction: Math.max(0, Math.min(1, remainingMs / UNDO_SEND_MS)),
    expired: remainingMs <= 0,
  };
}
