/** The time a task is due, and whose clock that's on if it isn't this person's. */
export const dueTime = (t: { dueTime: string | null; dueTz: string | null }, tz: string): string | null => t.dueTime && `${t.dueTime}${t.dueTz && t.dueTz !== tz ? ` (${t.dueTz})` : ""}`;
