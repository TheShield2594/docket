import type { Clock } from "@platform/auth";
import { timeOnly } from "@/lib/dates";

/** Workflow IDs are stored as snake_case ("in_review"); people read "In review". */
export function humanise(id: string): string {
  const words = id.replace(/[_-]+/g, " ").trim();
  return words ? words[0]!.toUpperCase() + words.slice(1) : id;
}

/**
 * Where a response stands, as a shape and a word. The shape never relies on
 * colour: a filled circle is the first stage (new), a ring is any later
 * stage, a square is decided, and a box with a bar is closed.
 */
export function standing(r: { status: string; firstStage: string | null; outcome: string | null; closed: boolean }) {
  if (r.closed) return { shape: "closed", text: r.outcome ? `Closed · ${humanise(r.outcome)}` : "Closed" } as const;
  if (r.outcome) return { shape: "decided", text: humanise(r.outcome) } as const;
  return { shape: r.status === r.firstStage ? "new" : "stage", text: humanise(r.status) } as const;
}

export function dateTime(d: Date, timeZone: string | undefined, clock: Clock) {
  return `${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone }).format(d)}, ${timeOnly(d, timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone, clock)}`;
}

export function shortDate(d: Date, now = new Date()) {
  const sameYear = d.getUTCFullYear() === now.getUTCFullYear();
  return new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", ...(sameYear ? {} : { year: "numeric" }) }).format(d);
}
