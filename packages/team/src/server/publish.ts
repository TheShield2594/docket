/**
 * Notes anyone on the web can read. The address can't be guessed, and is only
 * told to people here. It shows the note as it is now: nothing of who wrote it,
 * and nothing it links to except images.
 */
import { randomBytes } from "node:crypto";
import type { Session } from "@platform/auth";
import { and, eq, isNull, or } from "drizzle-orm";
import { guestText, readPicture } from "../text/index";
import { TeamError, type Core } from "./core";
import { files, fileVersions, notes, published } from "./db/schema";

export function createPublishing(core: Core) {
  const { db } = core;
  const gone = () => new TeamError("not_found", "This page doesn't exist, or it isn't shared any more.");
  async function noteAt(id: string) {
    const [r] = await db.select({ note: notes }).from(published).innerJoin(notes, eq(notes.id, published.noteId)).where(and(eq(published.id, id), isNull(notes.deletedAt)));
    if (!r) throw gone();
    return r.note;
  }

  return {
    /** The last part of its address, or null if it isn't published. */
    async of(session: Session | null, noteId: string): Promise<{ id: string; by: string; at: Date } | null> {
      const s = core.allow(session, "viewer");
      await core.mustSee(s, { kind: "note", id: noteId });
      const [p] = await db.select().from(published).where(eq(published.noteId, noteId));
      return p ? { id: p.id, by: core.nameOf(s, p.createdBy)!, at: p.createdAt } : null;
    },

    /** Whoever can change a note everyone here sees can publish it. A private one is only its owner's to publish. Published again, it gets another address. */
    async set(session: Session | null, noteId: string, on: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await core.mustSee(s, { kind: "note", id: noteId }, tx);
        const [n] = await tx.select().from(notes).where(eq(notes.id, noteId)).for("update");
        if (n!.isPrivate && n!.createdBy !== s.user.id) throw new TeamError("invalid", `Only ${core.nameOf(s, n!.createdBy)} can decide who sees this.`);
        if (on) await tx.insert(published).values({ id: randomBytes(18).toString("base64url"), noteId, createdBy: s.user.id }).onConflictDoNothing();
        else await tx.delete(published).where(eq(published.noteId, noteId));
        await core.emit(tx, s, "notes", noteId, n!.isPrivate ? [n!.createdBy, ...(await core.shareAudience(tx, "note", noteId))] : undefined);
      });
    },

    /** What someone outside sees. */
    async read(id: string): Promise<{ title: string; text: string; updatedAt: Date }> {
      const n = await noteAt(id);
      return { title: n.title, text: guestText(n.text, true), updatedAt: n.updatedAt };
    },

    /** An image shown in it, if everyone here can see that or it was added in this note. Writing its ID in a note isn't enough to get at someone's own file. */
    async image(id: string, fileId: string): Promise<{ storageKey: string; mimeType: string; size: number }> {
      const n = await noteAt(id);
      if (!n.text.split("\n").some((line) => readPicture(line)?.id === fileId)) throw gone();
      const [f] = await db
        .select({ storageKey: fileVersions.storageKey, mimeType: fileVersions.mimeType, size: fileVersions.size })
        .from(files)
        .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.number, files.version)))
        .where(and(eq(files.id, fileId), eq(files.workspaceId, n.workspaceId), or(n.isPrivate ? eq(files.noteId, n.id) : undefined, and(isNull(files.ownerId), isNull(files.channelId)))));
      if (!f) throw gone();
      return f;
    },
  };
}
