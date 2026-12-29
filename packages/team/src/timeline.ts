/** What has happened with a contact or company, in order. Pure: no database. */

export const TIMELINE_KINDS = { thread: "Mail", event: "Meetings", task: "Tasks", note: "Notes", message: "Messages", file: "Files", row: "Records", other: "Other" } as const;
export type TimelineKind = keyof typeof TIMELINE_KINDS;
/** Which part of the timeline a kind of thing is in. */
export const timelineKind = (kind: string): TimelineKind => (kind === "channel" || kind === "call" ? "message" : kind === "attachment" ? "file" : kind === "canvas" ? "note" : kind !== "other" && Object.hasOwn(TIMELINE_KINDS, kind) ? (kind as TimelineKind) : "other");

export interface TimelineItem {
  kind: TimelineKind;
  /** What it's called on screen, when that's more exact than `kind`. */
  what?: string | undefined;
  at: Date;
  title: string;
  href: string;
  detail?: string | undefined;
  done?: boolean | undefined;
  /** For a file that came by mail: it's downloaded, not opened. */
  download?: boolean | undefined;
  /** Only says something of them: not mail with them, or a meeting that was held. */
  only?: boolean | undefined;
  /** A whole day, which has no time of its own. */
  allDay?: boolean | undefined;
}

/** Newest first, with what's still to come before that. Each thing is there once, where it's newest. The same moment goes by title, so pages don't shuffle. */
export function orderTimeline(items: readonly TimelineItem[]): TimelineItem[] {
  const once = new Map<string, TimelineItem>();
  for (const i of items) {
    const has = once.get(i.href);
    if (!has || has.at < i.at) once.set(i.href, i);
  }
  return [...once.values()].sort((a, b) => b.at.getTime() - a.at.getTime() || (a.title < b.title ? -1 : a.title > b.title ? 1 : a.href < b.href ? -1 : 1));
}

/** The last time there was mail with them or a meeting, or null. What's still to come doesn't count, nor does writing about them here. */
export function lastContacted(items: readonly TimelineItem[], now: Date): Date | null {
  let last: Date | null = null;
  for (const i of items) if (!i.only && (i.kind === "thread" || i.kind === "event") && i.at <= now && (!last || i.at > last)) last = i.at;
  return last;
}

/** One part of it, and how many there are of each kind. */
export function pageOfTimeline(items: readonly TimelineItem[], show: TimelineKind | undefined, most: number): { items: TimelineItem[]; more: boolean; counts: Partial<Record<TimelineKind, number>> } {
  const counts: Partial<Record<TimelineKind, number>> = {};
  for (const i of items) counts[i.kind] = (counts[i.kind] ?? 0) + 1;
  const wanted = show ? items.filter((i) => i.kind === show) : items;
  return { items: wanted.slice(0, most), more: wanted.length > most, counts };
}
