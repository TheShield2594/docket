/**
 * Who has the app on their screen. An open page keeps saying so, through its live
 * connection, which it drops while it's hidden. Nobody has to say that they've left.
 */
import type { Session } from "@platform/auth";
import { and, eq, gt, lt } from "drizzle-orm";
import type { Core, Tx } from "./core";
import { presence } from "./db/schema";

/** Open pages say so every 25 seconds. Missing one doesn't count. */
export const ACTIVE_MS = 60_000;

export const onlineIn = async (tx: Tx, workspaceId: string, now = new Date()): Promise<string[]> =>
  (await tx.select({ id: presence.userId }).from(presence).where(and(eq(presence.workspaceId, workspaceId), gt(presence.seenAt, new Date(now.getTime() - ACTIVE_MS))))).map((p) => p.id);

export function createPresence(core: Core) {
  const { db } = core;
  return {
    /** This person has the app open now. */
    async here(session: Session | null, now = new Date()): Promise<void> {
      const s = core.allow(session, "viewer");
      await db
        .insert(presence)
        .values({ workspaceId: s.workspaceId, userId: s.user.id, seenAt: now })
        // Once is enough for someone with many tabs.
        .onConflictDoUpdate({ target: [presence.workspaceId, presence.userId], set: { seenAt: now }, setWhere: lt(presence.seenAt, new Date(now.getTime() - 15_000)) });
    },
    /** The people here who are active now, by ID. */
    async online(session: Session | null, now = new Date()): Promise<string[]> {
      const s = core.allow(session, "viewer");
      return onlineIn(db, s.workspaceId, now);
    },
  };
}
