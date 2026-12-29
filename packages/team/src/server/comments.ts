/** Discussion and history on a record. Used by tasks, notes, rows and contacts. */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, eq, inArray, or } from "drizzle-orm";
import { LIMITS, type EntityRef, type LiveTopic } from "../model";
import type { NoteAnchor } from "../note-anchor";
import { plainText } from "../text/index";
import { required, TeamError, type Core, type Pointer, type Tx } from "./core";
import { activity, comments, notifications, type ActivityRow, type CommentRow } from "./db/schema";

/** Who a change is by when a merged pull request made it. */
export const GITHUB = "github";

export type HistoryItem = ({ type: "comment"; at: Date; name: string } & { row: CommentRow }) | ({ type: "change"; at: Date; name: string } & { row: ActivityRow });

/** What a comment can have besides its text. */
export interface CommentMore {
  /** The comment it answers. */
  parentId?: string | undefined;
  /** The part of a note it's about. */
  anchor?: NoteAnchor | undefined;
}

const TOPIC: Record<string, LiveTopic> = { task: "tasks", note: "notes", canvas: "canvas", row: "databases", contact: "contacts", company: "contacts", thread: "mail" };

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

  const notFound = () => new TeamError("not_found", "That comment doesn't exist any more, or you can't see it.");
  /** A comment on something this person can see, locked. Its discussion is locked first, so answers can't come and go meanwhile. */
  async function mustFind(tx: Tx, s: Session, id: string): Promise<{ row: CommentRow; root: CommentRow; about: Pointer }> {
    const [found] = await tx.select().from(comments).where(and(eq(comments.id, id), eq(comments.workspaceId, s.workspaceId)));
    if (!found) throw notFound();
    const about = { kind: found.kind, id: found.entityId };
    await core.mustSee(s, about, tx);
    const [root] = await tx.select().from(comments).where(eq(comments.id, found.parentId ?? id)).for("update");
    const [row] = found.parentId ? await tx.select().from(comments).where(eq(comments.id, id)).for("update") : [root];
    if (!root || !row || row.deletedAt) throw notFound();
    return { row, root, about };
  }
  /** Tells the pages of whoever can see it. */
  async function changed(tx: Tx, s: Session, about: Pointer): Promise<void> {
    const ownerId = await core.ownerOf(tx, s, about);
    await core.emit(tx, s, TOPIC[about.kind]!, about.id, ownerId ? [ownerId, ...(await core.shareAudience(tx, about.kind, about.id))] : undefined);
  }
  /** What people's inboxes repeat of a comment. */
  const repeated = (row: CommentRow) => and(eq(notifications.workspaceId, row.workspaceId), eq(notifications.kind, row.kind), eq(notifications.entityId, row.entityId), eq(notifications.actorId, row.authorId), inArray(notifications.type, ["comment", "mention"]), eq(notifications.excerpt, plainText(row.body)));
  const tellInboxes = async (tx: Tx, s: Session, rows: { userId: string }[]) => {
    if (rows.length) await core.emit(tx, s, "inbox", undefined, [...new Set(rows.map((r) => r.userId))]);
  };
  const mustOwn = (s: Session, row: CommentRow, what: string) => {
    if (row.authorId !== s.user.id) throw new TeamError("invalid", `Only the person who wrote a comment can ${what} it.`);
  };

  /** What anyone can do with a comment on anything they can see. Making one is up to each app, which knows who to tell. */
  const service = {
    async edit(session: Session | null, id: string, body: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const text = required(body, "The comment", LIMITS.body);
      await db.transaction(async (tx) => {
        const { row, about } = await mustFind(tx, s, id);
        mustOwn(s, row, "change");
        if (text === row.body) return;
        await tx.update(comments).set({ body: text, editedAt: new Date() }).where(eq(comments.id, id));
        await tellInboxes(tx, s, await tx.update(notifications).set({ excerpt: plainText(text) }).where(repeated(row)).returning({ userId: notifications.userId }));
        await core.recordText(tx, s, { kind: "comment", id }, text, about);
        await changed(tx, s, about);
      });
    },

    /** Deletes it. One with answers leaves its place behind, for them to make sense. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const { row, root, about } = await mustFind(tx, s, id);
        mustOwn(s, row, "delete");
        const answers = await tx.select({ id: comments.id }).from(comments).where(eq(comments.parentId, root.id));
        await core.forget(tx, "comment", [id]);
        await tellInboxes(tx, s, await tx.delete(notifications).where(repeated(row)).returning({ userId: notifications.userId }));
        if (row === root && answers.length) await tx.update(comments).set({ body: "", deletedAt: new Date() }).where(eq(comments.id, id));
        else {
          // The last answer to one that's gone takes its place away too.
          const empty = root.deletedAt && answers.length === 1;
          await tx.delete(comments).where(eq(comments.id, empty ? root.id : id));
        }
        await changed(tx, s, about);
      });
    },

    /** Marks a discussion as dealt with, or opens it again. Whoever started it can, and whoever can change what it's about. */
    async resolve(session: Session | null, id: string, on: boolean): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        // Even one whose first comment is gone still has something to settle.
        const [found] = await tx.select().from(comments).where(and(eq(comments.id, id), eq(comments.workspaceId, s.workspaceId))).for("update");
        if (!found || found.parentId) throw notFound();
        const about = { kind: found.kind, id: found.entityId };
        await core.mustSee(s, about, tx);
        const ownerId = await core.ownerOf(tx, s, about);
        if (found.authorId !== s.user.id) {
          core.allow(s, "editor");
          if (ownerId && ownerId !== s.user.id) throw new TeamError("invalid", `Only ${core.nameOf(s, ownerId)} and whoever started a discussion can resolve it.`);
        }
        if (!!found.resolvedAt === on) return;
        await tx.update(comments).set(on ? { resolvedAt: new Date(), resolvedBy: s.user.id } : { resolvedAt: null, resolvedBy: null }).where(eq(comments.id, id));
        await changed(tx, s, about);
      });
    },
  };

  return {
    service,

    /** Everything said and changed, oldest first. Answers are in it like the rest, by when they were made. */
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
    async add(s: Session, about: Pointer, body: string, watchers: (string | null)[], topic: LiveTopic, audience?: string[], more: CommentMore = {}): Promise<CommentRow> {
      const text = required(body, "The comment", LIMITS.body);
      return db.transaction(async (tx) => {
        const involved: string[] = [];
        if (more.parentId) {
          const [root] = await tx.select().from(comments).where(and(eq(comments.id, more.parentId), eq(comments.kind, about.kind), eq(comments.entityId, about.id))).for("update");
          if (!root || root.parentId) throw notFound();
          // Someone has more to say, so it isn't settled.
          if (root.resolvedAt) await tx.update(comments).set({ resolvedAt: null, resolvedBy: null }).where(eq(comments.id, root.id));
          involved.push(...(await tx.selectDistinct({ id: comments.authorId }).from(comments).where(or(eq(comments.id, root.id), eq(comments.parentId, root.id)))).map((r) => r.id));
        }
        const [row] = await tx.insert(comments).values({ id: newId("cmt"), workspaceId: s.workspaceId, kind: about.kind, entityId: about.id, parentId: more.parentId ?? null, authorId: s.user.id, body: text, anchor: more.parentId ? null : (more.anchor ?? null), createdAt: new Date() }).returning();
        const mentioned = await core.recordText(tx, s, { kind: "comment", id: row!.id }, text, about);
        for (const id of new Set([...watchers, ...involved])) if (id && !mentioned.includes(id)) await core.notify(tx, s, id, "comment", about, text);
        await core.emit(tx, s, topic, about.id, audience);
        return row!;
      });
    },

    removeAll: (tx: Tx, about: Pointer): Promise<void> => removeEvery(tx, about.kind, [about.id]),
    removeEvery,
  };
}
export type Comments = Omit<ReturnType<typeof createComments>, "service">;
