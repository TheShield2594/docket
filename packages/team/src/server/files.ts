/**
 * Files: a place for the team's documents, in folders, with earlier versions kept.
 *
 * A file is seen by the whole workspace, by one person, or by the people in the
 * private conversation it was added in. One added in a private note or database
 * is its owner's, and seen by whoever they give that to. Folders pass on who sees them to
 * everything inside.
 */
import type { Session } from "@platform/auth";
import type { Billing } from "@platform/billing";
import { newId } from "@platform/core";
import { cleanFileName, sniffType, type Storage } from "@platform/storage";
import { and, asc, desc, eq, exists, ilike, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import { LIMITS, type EntityRef } from "../model";
import { like, required, TeamError, type Core, type Tx } from "./core";
import { channelMembers, channels, databases, fileLeftovers, files, fileVersions, folders, notes, type FileRow, type FileVersionRow, type FolderRow } from "./db/schema";
import type { createMail } from "./mail/index";

export type FileSpace = "shared" | "private" | "chats";
export interface FileItem extends FileRow {
  updatedByName: string;
}
export interface Upload {
  name: string;
  bytes: Uint8Array;
  folderId?: string | undefined;
  /** Where it goes without a folder: "shared", "private", or a channel's ID for a file added in chat. */
  home?: string | undefined;
  /** The note it's added in, instead: the same people can see it. */
  noteId?: string | undefined;
  /** Or the database. */
  databaseId?: string | undefined;
}

export interface FilesDeps {
  storage: Storage;
  billing: Billing;
  mail: Pick<ReturnType<typeof createMail>["service"], "attachment">;
}

export function createFiles(core: Core, { storage, billing, mail }: FilesDeps) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That file doesn't exist, or you can't see it.");
  const noFolder = () => new TeamError("not_found", "That folder doesn't exist, or you can't see it.");
  const inChannel = (s: Session) => exists(db.select({ x: sql`1` }).from(channelMembers).where(and(eq(channelMembers.channelId, files.channelId), eq(channelMembers.userId, s.user.id))));
  /** Files in a private note or database that this person was given, or may change. */
  const inGiven = (s: Session, edit = false) =>
    or(
      exists(db.select({ x: sql`1` }).from(notes).where(and(eq(notes.id, files.noteId), isNull(notes.deletedAt), edit ? core.givenTo(s, "note", notes.id, true) : or(core.givenTo(s, "note", notes.id), core.sharedWith(s, "note", notes.id))))),
      exists(db.select({ x: sql`1` }).from(databases).where(and(eq(databases.id, files.databaseId), isNull(databases.deletedAt), core.givenTo(s, "database", databases.id, edit)))),
    );
  const visible = (s: Session) => and(eq(files.workspaceId, s.workspaceId), or(and(isNull(files.ownerId), isNull(files.channelId)), eq(files.ownerId, s.user.id), inChannel(s), and(isNotNull(files.ownerId), inGiven(s))));
  const visibleFolder = (s: Session) => and(eq(folders.workspaceId, s.workspaceId), or(isNull(folders.ownerId), eq(folders.ownerId, s.user.id)));
  const ref = (f: FileRow): EntityRef => ({ kind: "file", id: f.id, title: f.name, detail: f.ownerId ? (f.noteId || f.databaseId ? "From something private" : "Only you") : f.channelId ? "From a private conversation" : undefined, isPrivate: f.ownerId !== null || f.channelId !== null, href: `/files/${f.id}` });

  core.register({
    kind: "file",
    resolve: async (tx, s, ids) => (await tx.select().from(files).where(and(visible(s), inArray(files.id, ids)))).map(ref),
    search: async (s, q, limit) => (await db.select().from(files).where(and(visible(s), ilike(files.name, like(q)))).orderBy(desc(files.updatedAt)).limit(limit)).map(ref),
  });

  async function audience(tx: Tx, f: Pick<FileRow, "ownerId" | "channelId" | "noteId" | "databaseId">): Promise<string[] | undefined> {
    if (f.ownerId) return [f.ownerId, ...(f.noteId ? await core.shareAudience(tx, "note", f.noteId) : []), ...(f.databaseId ? await core.shareAudience(tx, "database", f.databaseId) : [])];
    if (f.channelId) return (await tx.select({ id: channelMembers.userId }).from(channelMembers).where(eq(channelMembers.channelId, f.channelId))).map((m) => m.id);
    return undefined;
  }
  async function lock(tx: Tx, s: Session, id: string): Promise<FileRow> {
    const [f] = await tx.select().from(files).where(and(eq(files.id, id), visible(s))).for("update");
    if (!f) throw notFound();
    if (f.ownerId && f.ownerId !== s.user.id && !(await tx.select({ id: files.id }).from(files).where(and(eq(files.id, id), inGiven(s, true)))).length) throw new TeamError("invalid", `This file was shared with you to read. Only ${core.nameOf(s, f.ownerId)} can change it.`);
    return f;
  }
  /** Moving and deleting folders happen one at a time, so no folder can end up inside itself. */
  const oneAtATime = (tx: Tx, s: Session) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`folders:${s.workspaceId}`}))`);
  async function mustSeeFolder(tx: Tx, s: Session, id: string, hold?: "share" | "update"): Promise<FolderRow> {
    const query = tx.select().from(folders).where(and(eq(folders.id, id), visibleFolder(s)));
    const [f] = await (hold ? query.for(hold) : query);
    if (!f) throw noFolder();
    return f;
  }
  /** A folder and everything below it, locked. */
  async function tree(tx: Tx, id: string): Promise<FolderRow[]> {
    const all: FolderRow[] = [];
    for (let level = [id]; level.length; ) {
      const rows = await tx.select().from(folders).where(all.length ? inArray(folders.parentId, level) : inArray(folders.id, level)).for("update");
      all.push(...rows);
      level = rows.map((r) => r.id);
    }
    return all;
  }

  /** Usage is only ever reported: it never stops a file being kept or deleted. */
  async function count(workspaceId: string, bytes: number): Promise<boolean> {
    try {
      const r = bytes >= 0 ? await billing.recordUsage(workspaceId, "files", "storage_bytes", bytes) : await billing.releaseUsage(workspaceId, "files", "storage_bytes", -bytes);
      return r.overLimit;
    } catch (e) {
      console.error("Couldn't report storage used:", e);
      return false;
    }
  }

  /** Stores the content, then runs `save`. If that fails, the content goes again. */
  async function store<T>(s: Session, bytes: Uint8Array, name: string, save: (v: Pick<FileVersionRow, "storageKey" | "mimeType" | "size">) => Promise<T>): Promise<{ saved: T; overLimit: boolean }> {
    if (!bytes.byteLength) throw new TeamError("invalid", `"${name}" is empty.`);
    if (bytes.byteLength > LIMITS.file) throw new TeamError("invalid", `"${name}" is too big. Files can be up to ${LIMITS.file / 1_000_000} MB.`);
    const mimeType = sniffType(bytes) ?? "application/octet-stream";
    const storageKey = `team/${s.workspaceId}/${newId("obj")}`;
    // Counted before anyone can see it: afterwards, someone could delete it before it had been.
    const overLimit = await count(s.workspaceId, bytes.byteLength);
    try {
      await storage.putObject(storageKey, bytes, { mimeType, size: bytes.byteLength });
      return { saved: await save({ storageKey, mimeType, size: bytes.byteLength }), overLimit };
    } catch (e) {
      await storage.deleteObject(storageKey).catch((x: unknown) => console.error("Couldn't tidy up after a failed upload:", x));
      await count(s.workspaceId, -bytes.byteLength);
      throw e;
    }
  }

  const leave = async (tx: Tx, s: Session, versions: FileVersionRow[]) => {
    if (versions.length) await tx.insert(fileLeftovers).values(versions.map((v) => ({ storageKey: v.storageKey, workspaceId: s.workspaceId, size: v.size })));
  };
  /** Removes what deleted files left in storage. What can't be removed now stays on the list for the worker. */
  async function tidy(keys?: string[]): Promise<void> {
    const left = await db.select().from(fileLeftovers).where(keys ? inArray(fileLeftovers.storageKey, keys) : undefined).orderBy(asc(fileLeftovers.createdAt)).limit(1000);
    for (const l of left)
      try {
        await storage.deleteObject(l.storageKey);
        // Whoever takes it off the list is the one who counts it, so it's never counted twice.
        const [mine] = await db.delete(fileLeftovers).where(eq(fileLeftovers.storageKey, l.storageKey)).returning();
        if (mine) await count(l.workspaceId, -l.size);
      } catch (e) {
        console.error("Couldn't remove a deleted file from storage. It will be tried again:", e);
      }
  }

  async function read(key: string): Promise<Uint8Array> {
    const object = await storage.getObject(key);
    if (!object) throw new TeamError("not_found", "The file is missing from storage.");
    const parts: Buffer[] = [];
    for await (const part of object.body) parts.push(part as Buffer);
    return Buffer.concat(parts);
  }

  async function place(tx: Tx, s: Session, to: Pick<Upload, "folderId" | "home" | "noteId" | "databaseId">): Promise<Pick<FileRow, "folderId" | "ownerId" | "channelId" | "noteId" | "databaseId">> {
    const nowhere = { folderId: null, ownerId: null, channelId: null, noteId: null, databaseId: null };
    if (to.databaseId) {
      const [d] = await tx.select().from(databases).where(and(eq(databases.id, to.databaseId), eq(databases.workspaceId, s.workspaceId), isNull(databases.deletedAt), core.seesDatabase(s), core.editsDatabase(s))).for("share");
      if (!d) throw new TeamError("not_found", "That database doesn't exist, or you can't change it.");
      return { ...nowhere, ownerId: d.everyone === "none" ? d.createdBy : null, databaseId: d.id };
    }
    if (to.noteId) {
      // Held, so it can't be made private at the same moment and leave this file behind.
      const [n] = await tx.select().from(notes).where(and(eq(notes.id, to.noteId), eq(notes.workspaceId, s.workspaceId), isNull(notes.deletedAt), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id), core.givenTo(s, "note", notes.id, true)))).for("share");
      if (!n) throw new TeamError("not_found", "That note doesn't exist, or you can't see it.");
      return { ...nowhere, ownerId: n.isPrivate ? n.createdBy : null, noteId: n.id };
    }
    if (to.folderId) return { ...nowhere, folderId: to.folderId, ownerId: (await mustSeeFolder(tx, s, to.folderId, "share")).ownerId };
    if (!to.home || to.home === "shared") return nowhere;
    if (to.home === "private") return { ...nowhere, ownerId: s.user.id };
    const [c] = await tx
      .select()
      .from(channels)
      .where(and(eq(channels.id, to.home), eq(channels.workspaceId, s.workspaceId), or(eq(channels.type, "public"), exists(db.select({ x: sql`1` }).from(channelMembers).where(and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, s.user.id)))))));
    if (!c) throw new TeamError("not_found", "That conversation doesn't exist, or you're not in it.");
    // Everyone can read a public channel, so its files are everyone's too.
    return { ...nowhere, channelId: c.type === "public" ? null : c.id };
  }

  async function addVersion(s: Session, id: string, bytes: Uint8Array): Promise<{ overLimit: boolean }> {
    const [seen] = await db.select().from(files).where(and(eq(files.id, id), visible(s)));
    if (!seen) throw notFound();
    const { overLimit } = await store(s, bytes, seen.name, (v) =>
      db.transaction(async (tx) => {
        const f = await lock(tx, s, id);
        const number = f.version + 1;
        const now = new Date();
        await tx.insert(fileVersions).values({ fileId: id, number, ...v, createdBy: s.user.id, createdAt: now });
        await tx.update(files).set({ version: number, mimeType: v.mimeType, size: v.size, updatedBy: s.user.id, updatedAt: now }).where(eq(files.id, id));
        await core.emit(tx, s, "files", id, await audience(tx, f));
      }),
    );
    return { overLimit };
  }

  async function add(s: Session, input: Upload, after?: (tx: Tx, f: FileRow) => Promise<void>): Promise<{ file: FileRow; overLimit: boolean }> {
    const name = cleanFileName(input.name);
    const { saved, overLimit } = await store(s, input.bytes, name, (v) =>
      db.transaction(async (tx) => {
        const now = new Date();
        const [f] = await tx
          .insert(files)
          .values({ id: newId("fle"), workspaceId: s.workspaceId, ...(await place(tx, s, input)), name, mimeType: v.mimeType, size: v.size, createdBy: s.user.id, createdAt: now, updatedBy: s.user.id, updatedAt: now })
          .returning();
        await tx.insert(fileVersions).values({ fileId: f!.id, number: 1, ...v, createdBy: s.user.id, createdAt: now });
        await after?.(tx, f!);
        await core.emit(tx, s, "files", f!.id, await audience(tx, f!));
        return f!;
      }),
    );
    return { file: saved, overLimit };
  }

  /** Something others can see can't be taken from them by anyone but the person who added it. */
  function mayHide(s: Session, things: { createdBy: string }[]) {
    if (things.some((t) => t.createdBy !== s.user.id)) throw new TeamError("invalid", "Only the person who added something can move it where others can't see it.");
  }
  const allowRemove = (s: Session, things: { createdBy: string }[]) => {
    if (things.some((t) => t.createdBy !== s.user.id)) core.allow(s, "admin");
  };

  return {
    /** What's in a folder, or at the top of a space. With `q`, every file whose name matches. */
    async list(session: Session | null, query: { folderId?: string | undefined; space?: FileSpace | undefined; q?: string | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const path: FolderRow[] = [];
      for (let id = query.folderId ?? null; id; id = path[0]!.parentId) path.unshift(await mustSeeFolder(db, s, id));
      const folder = path.at(-1) ?? null;
      const space: FileSpace = folder ? (folder.ownerId ? "private" : "shared") : (query.space ?? "shared");
      const mine = space === "private" ? s.user.id : null;
      const searching = !!query.q?.trim();
      const where = searching
        ? ilike(files.name, like(query.q!))
        : space === "chats"
          ? isNotNull(files.channelId)
          : and(isNull(files.channelId), folder ? eq(files.folderId, folder.id) : and(isNull(files.folderId), mine ? eq(files.ownerId, mine) : isNull(files.ownerId)));
      const [subfolders, rows] = await Promise.all([
        searching || space === "chats"
          ? []
          : db
              .select()
              .from(folders)
              .where(and(visibleFolder(s), folder ? eq(folders.parentId, folder.id) : and(isNull(folders.parentId), mine ? eq(folders.ownerId, mine) : isNull(folders.ownerId))))
              .orderBy(asc(sql`lower(${folders.name})`)),
        db.select().from(files).where(and(visible(s), where)).orderBy(asc(sql`lower(${files.name})`), asc(files.createdAt)).limit(500),
      ]);
      return { space, folder, path, folders: subfolders, files: rows.map((f): FileItem => ({ ...f, updatedByName: core.nameOf(s, f.updatedBy)! })) };
    },

    /** Every folder this person can see, as paths, for choosing where to move something. */
    async places(session: Session | null): Promise<{ id: string; label: string; ownerId: string | null }[]> {
      const s = core.allow(session, "viewer");
      const all = await db.select().from(folders).where(visibleFolder(s));
      const by = new Map(all.map((f) => [f.id, f]));
      const label = (f: FolderRow): string => {
        const parent = f.parentId ? by.get(f.parentId) : undefined;
        return `${parent ? label(parent) : f.ownerId ? "Only me" : "Shared"} / ${f.name}`;
      };
      return all.map((f) => ({ id: f.id, label: label(f), ownerId: f.ownerId })).sort((a, b) => a.label.localeCompare(b.label));
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [f] = await db.select().from(files).where(and(eq(files.id, id), visible(s)));
      if (!f) throw notFound();
      const [versions, linked, [channel]] = await Promise.all([
        db.select().from(fileVersions).where(eq(fileVersions.fileId, id)).orderBy(desc(fileVersions.number)),
        core.linked(s, { kind: "file", id }),
        f.channelId ? core.resolve(s, [{ kind: "channel", id: f.channelId }]).then((m) => [...m.values()]) : [],
      ]);
      return { file: f, channel, linked, versions: versions.map((v) => ({ ...v, createdByName: core.nameOf(s, v.createdBy)! })) };
    },

    /** Where a version's content is, if this person may open the file. The newest without `number`. */
    async content(session: Session | null, id: string, number?: number): Promise<{ name: string; storageKey: string; mimeType: string; size: number }> {
      const s = core.allow(session, "viewer");
      const [r] = await db
        .select({ name: files.name, storageKey: fileVersions.storageKey, mimeType: fileVersions.mimeType, size: fileVersions.size })
        .from(files)
        .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.number, number ?? files.version)))
        .where(and(eq(files.id, id), visible(s)));
      if (!r) throw notFound();
      return r;
    },

    async upload(session: Session | null, input: Upload): Promise<{ file: FileRow; overLimit: boolean }> {
      return add(core.allow(session, "editor"), input);
    },

    /** Replaces a file's content. What it replaces stays as an earlier version. */
    async addVersion(session: Session | null, id: string, bytes: Uint8Array): Promise<{ overLimit: boolean }> {
      return addVersion(core.allow(session, "editor"), id, bytes);
    },

    /** Makes an earlier version the newest again, as a copy, so nothing in between is lost. */
    async restore(session: Session | null, id: string, number: number): Promise<void> {
      const s = core.allow(session, "editor");
      const [v] = await db.select({ key: fileVersions.storageKey }).from(fileVersions).innerJoin(files, eq(files.id, fileVersions.fileId)).where(and(eq(files.id, id), visible(s), eq(fileVersions.number, number)));
      if (!v) throw notFound();
      await addVersion(s, id, await read(v.key));
    },

    /** Keeps a copy of a mail attachment. From a personal mailbox, only its owner sees the copy. */
    async saveAttachment(session: Session | null, attachmentId: string): Promise<FileRow> {
      const s = core.allow(session, "editor");
      const a = await mail.attachment(s, attachmentId);
      const { file } = await add(s, { name: a.name, bytes: await read(a.storageKey), home: a.shared ? "shared" : "private" }, (tx, f) => core.linkSource(tx, s, { kind: "file", id: f.id }, { kind: "thread", id: a.threadId }));
      return file;
    },

    async rename(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const clean = cleanFileName(required(name, "The name", LIMITS.title));
      await db.transaction(async (tx) => {
        const f = await lock(tx, s, id);
        await tx.update(files).set({ name: clean, updatedBy: s.user.id, updatedAt: new Date() }).where(eq(files.id, id));
        await core.emit(tx, s, "files", id, await audience(tx, f));
      });
    },

    /** Moves a file to a folder, or to the top of "shared" or "private". Who sees it changes to match. */
    async move(session: Session | null, id: string, to: { folderId?: string | undefined; home?: "shared" | "private" | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        // The folder first, as moving and deleting folders do: the other way round, each could wait for the other.
        const next = await place(tx, s, to);
        const f = await lock(tx, s, id);
        // Out of a private conversation counts too: it wasn't only this person's to share.
        if (f.channelId || (!f.ownerId && next.ownerId) || (f.ownerId && f.ownerId !== s.user.id)) mayHide(s, [f]);
        const before = await audience(tx, f);
        await tx.update(files).set(next).where(eq(files.id, id));
        await core.emit(tx, s, "files", id, next.ownerId ? before : undefined);
      });
    },

    /** Deletes a file and its versions. Whoever added it can, and admins. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const gone = await db.transaction(async (tx) => {
        const f = await lock(tx, s, id);
        allowRemove(s, [f]);
        const versions = await tx.select().from(fileVersions).where(eq(fileVersions.fileId, id));
        await leave(tx, s, versions);
        await core.forget(tx, "file", [id]);
        await tx.delete(files).where(eq(files.id, id));
        await core.emit(tx, s, "files", id, await audience(tx, f));
        return versions;
      });
      if (gone.length) await tidy(gone.map((v) => v.storageKey));
    },

    async createFolder(session: Session | null, input: { name: string; parentId?: string | undefined; isPrivate?: boolean | undefined }): Promise<FolderRow> {
      const s = core.allow(session, "editor");
      const name = required(input.name, "The name", LIMITS.title);
      return db.transaction(async (tx) => {
        const parent = input.parentId ? await mustSeeFolder(tx, s, input.parentId, "share") : null;
        const ownerId = parent ? parent.ownerId : input.isPrivate ? s.user.id : null;
        const [row] = await tx.insert(folders).values({ id: newId("fdr"), workspaceId: s.workspaceId, parentId: parent?.id ?? null, name, ownerId, createdBy: s.user.id }).returning();
        await core.emit(tx, s, "files", undefined, ownerId ? [ownerId] : undefined);
        return row!;
      });
    },

    async renameFolder(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const clean = required(name, "The name", LIMITS.title);
      await db.transaction(async (tx) => {
        const f = await mustSeeFolder(tx, s, id, "update");
        await tx.update(folders).set({ name: clean }).where(eq(folders.id, id));
        await core.emit(tx, s, "files", undefined, f.ownerId ? [f.ownerId] : undefined);
      });
    },

    /** Moves a folder with everything in it. */
    async moveFolder(session: Session | null, id: string, to: { folderId?: string | undefined; home?: "shared" | "private" | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const folder = await mustSeeFolder(tx, s, id);
        const all = await tree(tx, id);
        if (to.folderId && all.some((f) => f.id === to.folderId)) throw new TeamError("invalid", "A folder can't go inside itself.");
        const parent = to.folderId ? await mustSeeFolder(tx, s, to.folderId, "share") : null;
        const ownerId = parent ? parent.ownerId : to.home === "private" ? s.user.id : null;
        const ids = all.map((f) => f.id);
        if (!folder.ownerId && ownerId) mayHide(s, [...all, ...(await tx.select({ createdBy: files.createdBy }).from(files).where(inArray(files.folderId, ids)))]);
        await tx.update(folders).set({ parentId: parent?.id ?? null }).where(eq(folders.id, id));
        await tx.update(folders).set({ ownerId }).where(inArray(folders.id, ids));
        await tx.update(files).set({ ownerId }).where(inArray(files.folderId, ids));
        await core.emit(tx, s, "files", undefined, folder.ownerId && ownerId ? [ownerId] : undefined);
      });
    },

    /** Deletes a folder and everything in it. Someone else's files in it need an admin. */
    async removeFolder(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const gone = await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const folder = await mustSeeFolder(tx, s, id);
        const all = await tree(tx, id);
        const ids = all.map((f) => f.id);
        const inside = await tx.select().from(files).where(inArray(files.folderId, ids)).for("update");
        allowRemove(s, [...all, ...inside]);
        const fileIds = inside.map((f) => f.id);
        const versions = fileIds.length ? await tx.select().from(fileVersions).where(inArray(fileVersions.fileId, fileIds)) : [];
        await leave(tx, s, versions);
        await core.forget(tx, "file", fileIds);
        if (fileIds.length) await tx.delete(files).where(inArray(files.id, fileIds));
        await tx.delete(folders).where(inArray(folders.id, ids));
        await core.emit(tx, s, "files", undefined, folder.ownerId ? [folder.ownerId] : undefined);
        return versions;
      });
      if (gone.length) await tidy(gone.map((v) => v.storageKey));
    },

    /** For the worker: finishes deletions that storage didn't manage at the time. */
    tidy: () => tidy(),

    /** Bytes the workspace's files take up, every version included. */
    async used(session: Session | null): Promise<number> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ n: sql<string>`coalesce(sum(${fileVersions.size}), 0)` }).from(fileVersions).innerJoin(files, eq(files.id, fileVersions.fileId)).where(eq(files.workspaceId, s.workspaceId));
      return Number(r!.n);
    },
  };
}
