import type { Clock } from "@platform/auth";
import { sayTime } from "@/lib/dates";

/** The time a task is due, and whose clock that's on if it isn't this person's. */
export const dueTime = (t: { dueTime: string | null; dueTz: string | null }, tz: string, clock: Clock): string | null => t.dueTime && `${sayTime(t.dueTime, clock)}${t.dueTz && t.dueTz !== tz ? ` (${t.dueTz})` : ""}`;
