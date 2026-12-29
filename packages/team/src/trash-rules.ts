/** How long things stay in the trash. Pure. */
import { TRASH_DAYS } from "./model";

const DAY = 86_400_000;
/** What was deleted before this goes for good. */
export const trashCutoff = (now: Date): Date => new Date(now.getTime() - TRASH_DAYS * DAY);
/** Whole days until it goes for good, and none on the last one. */
export const daysLeft = (deletedAt: Date, now: Date): number => Math.max(0, Math.floor((deletedAt.getTime() + TRASH_DAYS * DAY - now.getTime()) / DAY));
