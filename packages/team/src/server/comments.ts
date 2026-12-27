/** Discussion and history on a record. Used by tasks, notes, rows and contacts. */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, eq, inArray } from "drizzle-orm";
import { LIMITS, type EntityRef, type LiveTopic } from "../model";
import { required, type Core, type Pointer, type Tx } from "./core";
import { activity, comments, type ActivityRow, type CommentRow } from "./db/schema";

/** Who a change is by when a merged pull request made it. */
export const GITHUB = "github";

export type HistoryItem = ({ type: "comment"; at: Date; name: string } & { row: CommentRow }) | ({ type: "change"; at: Date; name: string } & { row: ActivityRow });

export function createComments(core: Core) {
  const { db } = core;

  // A comment that mentions something shows up there as the record it was made on.
  core.register({
    kind: "comment",
    async resolve(tx, s, ids) {
      const rows = await tx.select().from(comments).where(and(eq(comments.workspaceId, s.workspaceId), inArray(comments.id, ids)));
      const parents = await core.resolve(s, rows.map((r) => ({ kind: r.kind, id: r.entityId })), tx);
      return rows.flatMap((r): EntityRef[] => {
        const parent = parents.get(`${r.kind}:${r.entityId}`);
        return parent ? [parent] : [];
      });
    },
  });

  async function removeEvery(tx: Tx, kind: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const gone = await tx.delete(comments).where(and(eq(comments.kind, kind), inArray(comments.entityId, ids))).returning({ id: comments.id });
    await core.forget(tx, "comment", gone.map((c) => c.id));
    await tx.delete(activity).where(and(eq(activity.kind, kind), inArray(activity.entityId, ids)));
  }

  return {
    async history(s: Session, about: Pointer): Promise<HistoryItem[]> {
      const [said, changed] = await Promise.all([
        db.select().from(comments).where(and(eq(comments.kind, about.kind), eq(comments.entityId, about.id))).orderBy(asc(comments.createdAt)),
        db.select().from(activity).where(and(eq(activity.kind, about.kind), eq(activity.entityId, about.id))).orderBy(asc(activity.at), asc(activity.id)),
      ]);
      const items: HistoryItem[] = [
        ...changed.map((row) => ({ type: "change" as const, at: row.at, name: row.actorId === GITHUB ? "GitHub" : core.nameOf(s, row.actorId)!, row })),
        ...said.map((row) => ({ type: "comment" as const, at: row.createdAt, name: core.nameOf(s, row.authorId)!, row })),
      ];
      return items.sort((a, b) => a.at.getTime() - b.at.getTime());
    },

    /** Everyone who has said something about it. */
    authors: async (about: Pointer): Promise<string[]> => (await db.selectDistinct({ id: comments.authorId }).from(comments).where(and(eq(comments.kind, about.kind), eq(comments.entityId, about.id)))).map((r) => r.id),

    /** The caller has checked that `s` may see `about`. For something not everyone can see, `audience` says who can. */
    async add(s: Session, about: Pointer, body: string, watchers: (string | null)[], topic: LiveTopic, audience?: string[]): Promise<CommentRow> {
      const text = required(body, "The comment", LIMITS.body);
      return db.transaction(async (tx) => {
        const [row] = await tx.insert(comments).values({ id: newId("cmt"), workspaceId: s.workspaceId, kind: about.kind, entityId: about.id, authorId: s.user.id, body: text, createdAt: new Date() }).returning();
        const mentioned = await core.recordText(tx, s, { kind: "comment", id: row!.id }, text, about);
        for (const id of new Set(watchers)) if (id && !mentioned.includes(id)) await core.notify(tx, s, id, "comment", about, text);
        await core.emit(tx, s, topic, about.id, audience);
        return row!;
      });
    },

    removeAll: (tx: Tx, about: Pointer): Promise<void> => removeEvery(tx, about.kind, [about.id]),
    removeEvery,
  };
}
export type Comments = ReturnType<typeof createComments>;
