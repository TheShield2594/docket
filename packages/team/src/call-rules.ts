/**
 * Who may do what in a call, once it's known that they can see where it's held. That's asked first, and always.
 * No server imports, so it can be tested without a database or a call server.
 */

/** `waiting` to be let in, `admitted`, `denied` by a host while waiting, or `removed` after being in. */
export type CallState = "waiting" | "admitted" | "denied" | "removed";

export interface CallFacts {
  startedBy: string;
  /** Someone the call was handed to. */
  hostId: string | null;
  /** Whoever made the event it's held in. */
  ownerId: string | null;
  lobby: boolean;
  locked: boolean;
}

export const isHost = (c: Pick<CallFacts, "startedBy" | "hostId" | "ownerId">, userId: string): boolean => [c.startedBy, c.hostId, c.ownerId].includes(userId);

/** Whether `actor` may let in, mute or remove `target`, or hand the call to them. Hosts can't do it to each other or themselves. */
export const canActOn = (c: Pick<CallFacts, "startedBy" | "hostId" | "ownerId">, actor: string, target: string): boolean => isHost(c, actor) && !isHost(c, target);

export type Entry = "in" | "wait" | "locked" | "refused";
/** What happens when someone who can see where the call is held comes to it. `state` is what's known of them from before. */
export function entryOf(c: CallFacts, userId: string, state: CallState | null): Entry {
  if (isHost(c, userId)) return "in";
  // Only a host can change this, so coming back, or an invitation from someone else, doesn't.
  if (state === "removed" || state === "denied") return "refused";
  // A dropped connection isn't leaving: whoever was in may come back to a locked call.
  if (state === "admitted") return "in";
  // Whoever was already at the door when it was locked can still be let in.
  if (c.locked) return state === "waiting" ? "wait" : "locked";
  return c.lobby ? "wait" : "in";
}

/** Who takes over when no host is there: whoever has been in it longest. `present` is in that order. Null if there's no need, or nobody. */
export const nextHost = (c: Pick<CallFacts, "startedBy" | "hostId" | "ownerId">, present: string[]): string | null => (present.some((id) => isHost(c, id)) ? null : (present[0] ?? null));
