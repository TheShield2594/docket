import { addDays, dayOf, fromLocal } from "./time";

/** Times offered to put something off until. Shared by server and browser. */
export const SNOOZES = [
  { id: "later", label: "Later today" },
  { id: "tomorrow", label: "Tomorrow morning" },
  { id: "week", label: "Next week" },
] as const;
const MORNING = "09:00";

/** When "tomorrow morning" and the like are, where this person is. Null if `choice` isn't one of them. */
export function snoozeUntil(choice: string, tz: string, now = new Date()): Date | null {
  const today = dayOf(now, tz);
  if (choice === "later") return new Date(now.getTime() + 3 * 3_600_000);
  if (choice === "tomorrow") return fromLocal(`${addDays(today, 1)}T${MORNING}`, tz);
  if (choice === "week") return fromLocal(`${addDays(today, 7 - ((new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7))}T${MORNING}`, tz);
  return null;
}
