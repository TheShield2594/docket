/** One list of everything waiting for a person, whichever app it came from. */
import type { Session } from "@platform/auth";
import { and, count, desc, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { EntityRef } from "../model";
import type { Core, Pointer } from "./core";
import { notifications, type NotificationRow } from "./db/schema";

export interface InboxItem extends NotificationRow {
  actorName: string | null;
  about: EntityRef;
}

/** What the inbox can be narrowed to. */
export const INBOX_SHOW = { mail: ["thread"], chat: ["channel", "message"], tasks: ["task"], notes: ["note", "canvas"], events: ["event"] } as const;
export type InboxShow = keyof typeof INBOX_SHOW;
export interface InboxQuery {
  done?: boolean | undefined;
  unread?: boolean | undefined;
  show?: InboxShow | undefined;
}

export function createInbox(core: Core) {
  const { db } = core;
  const mine = (s: Session) => and(eq(notifications.workspaceId, s.workspaceId), eq(notifications.userId, s.user.id));

  return {
    async list(session: Session | null, { done, unread, show }: InboxQuery = {}): Promise<InboxItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select()
        .from(notifications)
        .where(and(mine(s), done ? isNotNull(notifications.doneAt) : isNull(notifications.doneAt), unread ? isNull(notifications.readAt) : undefined, show ? inArray(notifications.kind, [...INBOX_SHOW[show]]) : undefined))
        .orderBy(desc(done ? notifications.doneAt : notifications.createdAt))
        .limit(200);
      const refs = await core.resolve(s, rows.map((r) => ({ kind: r.kind, id: r.entityId })));
      // Things since deleted or made private drop out.
      return rows.flatMap((r) => {
        const about = refs.get(`${r.kind}:${r.entityId}`);
        return about ? [{ ...r, about, actorName: core.nameOf(s, r.actorId) }] : [];
      });
    },

    async unread(session: Session | null): Promise<number> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ n: count() }).from(notifications).where(and(mine(s), isNull(notifications.doneAt), isNull(notifications.readAt)));
      return r!.n;
    },

    async setDone(session: Session | null, ids: string[], done: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      if (!ids.length) return;
      const now = new Date();
      await db.transaction(async (tx) => {
        const rows = await tx.select().from(notifications).where(and(mine(s), inArray(notifications.id, ids))).for("update");
        for (const r of rows) {
          if (done) await tx.update(notifications).set({ doneAt: now, readAt: r.readAt ?? now }).where(eq(notifications.id, r.id));
          else {
            // A newer one about the same thing may have arrived since; that one stands.
            const [open] = await tx.select({ id: notifications.id }).from(notifications).where(and(mine(s), isNull(notifications.doneAt), eq(notifications.type, r.type), eq(notifications.kind, r.kind), eq(notifications.entityId, r.entityId)));
            if (!open) await tx.update(notifications).set({ doneAt: null }).where(eq(notifications.id, r.id));
          }
        }
        await core.emit(tx, s, "inbox", undefined, [s.user.id]);
      });
    },

    /** Call when someone opens a thing: its notifications are read, and direct messages are done with. */
    async markSeen(session: Session | null, about: Pointer[]): Promise<boolean> {
      const s = core.allow(session, "viewer");
      const now = new Date();
      let changed = 0;
      for (const p of about) {
        const open = and(mine(s), eq(notifications.kind, p.kind), eq(notifications.entityId, p.id), isNull(notifications.doneAt));
        changed += (await db.update(notifications).set({ readAt: now, doneAt: now }).where(and(open, eq(notifications.type, "dm"))).returning({ id: notifications.id })).length;
        changed += (await db.update(notifications).set({ readAt: now }).where(and(open, isNull(notifications.readAt))).returning({ id: notifications.id })).length;
      }
      if (changed) await core.emit(db, s, "inbox", undefined, [s.user.id]);
      return changed > 0;
    },
  };
}
