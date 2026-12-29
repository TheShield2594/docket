import type { MailState } from "@platform/team/server";

/** How conversations were, as sent back by a browser. */
export function readStates(states: MailState[]): MailState[] {
  const at = (d: Date | null) => (d ? new Date(d) : null);
  return states.slice(0, 200).map((x) => ({ id: String(x.id), unread: !!x.unread, flagged: !!x.flagged, archivedAt: at(x.archivedAt), trashedAt: at(x.trashedAt), snoozedUntil: at(x.snoozedUntil), snoozedBy: x.snoozedBy ? String(x.snoozedBy) : null, mutedAt: at(x.mutedAt), lastAt: new Date(x.lastAt), came: Number(x.came) }));
}
