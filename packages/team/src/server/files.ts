/**
 * Files: a place for the team's documents, in folders, with earlier versions kept.
 *
 * A file is seen by the whole workspace, by one person, or by the people in the
 * private conversation it was added in. Folders pass on who sees them to
 * everything inside.
 */
import { AccessDenied, type Session } from "@platform/auth";
import type { Billing } from "@platform/billing";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { cleanFileName, sniffType, type Storage } from "@platform/storage";
import { parseCsv } from "@platform/core";
import { and, asc, count as countOf, desc, eq, exists, ilike, inArray, isNotNull, isNull, lt, lte, or, sql, type SQL } from "drizzle-orm";
import { around, freeName, previewKind, readText, type FileSort, type PreviewKind } from "../file-kind";
import { CANVAS_LIMITS } from "../canvas";
import { isImage, LIMITS, TRASH_DAYS, type EntityRef } from "../model";
import { like, required, TeamError, type Core, type Tx } from "./core";
import { canvasImages, channelMembers, channels, databases, favourites, fileLeftovers, fileOpens, files, fileTexts, fileVersions, folders, notes, tableRows, tasks, type FileRow, type FileVersionRow, type FolderRow } from "./db/schema";
import type { createMail } from "./mail/index";
import { leaveImages } from "./notes";
import { officeText, readOffice, type OfficePart } from "./office";
import { visibleTasks } from "./tasks";
import { closedOnes, openTo, peopleIn } from "./team-calendars";
import type { Trashed } from "./trash";
import type { ZipEntry } from "./zip";

export type FileSpace = "shared" | "private" | "chats";
export interface FileItem extends FileRow {
  updatedByName: string;
  createdByName: string;
  /** Where it says what was searched for, if that's not in its name. */
  says?: string | undefined;
}
export interface FileQuery {
  folderId?: string | undefined;
  space?: FileSpace | undefined;
  /** This person's own lists, from everywhere. */
  show?: "starred" | "recent" | undefined;
  /** Every file whose name or words match. */
  q?: string | undefined;
  sort?: FileSort | undefined;
  desc?: boolean | undefined;
}
export type FileTarget = { kind: "file" | "folder"; id: string };
/** How it went for several at once. Each is done or not by itself. */
export interface Several {
  done: number;
  failed: (FileTarget & { name: string; error: string })[];
}
/** What a file says, read here. `cut` when there's more of it. */
export type FileShown = { kind: "text" | "markdown"; text: string; cut: boolean } | { kind: "table"; rows: string[][]; cut: boolean } | { kind: "office"; parts: OfficePart[]; cut: boolean };

/** How much is read to show or search a file, and how much of that is kept for searching. */
const SHOW_BYTES = 500_000;
const READ_BYTES = 5_000_000;
const OFFICE_BYTES = 25_000_000;
const SEARCHED = 500_000;
const SHOW_ROWS = 500;
/** How many found files say where. Finding the place means going through all of their words. */
const QUOTED = 50;
const SHOW_COLUMNS = 50;
const RECENT = 50;
/** The biggest picture shown among messages. Bigger ones are a link. */
const SHOWN_IN_PLACE = 10_000_000;
/** How many files are copied for one forwarded message. */
const COPIES = 20;
const SEVERAL = 200;
/** Rows changed by one statement at most, when there's no telling how many there are. */
const AT_ONCE = 500;
/** How often a file is read for searching before giving up on it. */
const TRIES = 5;
const ZIP = { files: 2000, bytes: 2_000_000_000 } as const;
export interface Upload {
  name: string;
  bytes: Uint8Array;
  folderId?: string | undefined;
  /** Where it goes without a folder: "shared", "private", or a channel's ID for a file added in chat. */
  home?: string | undefined;
  /** The note it's added in, instead: the same people can see it. */
  noteId?: string | undefined;
  /** The row of a database it's added in, instead: in a private one it's its owner's, and otherwise everyone's. */
  rowId?: string | undefined;
  /** The task it's added in, instead: the same people can see it. */
  taskId?: string | undefined;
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
  /** Whether this person may see a file, in the trash or not. */
  const allowed = (s: Session) => and(eq(files.workspaceId, s.workspaceId), or(and(isNull(files.ownerId), isNull(files.channelId), openTo(db, s, files.teamCalendarId)), eq(files.ownerId, s.user.id), inChannel(s)));
  const visible = (s: Session) => and(allowed(s), isNull(files.deletedAt));
  const allowedFolder = (s: Session) => and(eq(folders.workspaceId, s.workspaceId), or(isNull(folders.ownerId), eq(folders.ownerId, s.user.id)));
  const visibleFolder = (s: Session) => and(allowedFolder(s), isNull(folders.deletedAt));
  /** Only ever used beside `visible`, so what's in a file someone can't open never shows that it's there. */
  const says = (q: string) => inArray(files.id, db.select({ id: fileTexts.fileId }).from(fileTexts).where(ilike(fileTexts.text, like(q))));
  const refs = async (tx: Database | Tx, rows: FileRow[]): Promise<EntityRef[]> => {
    const closed = await closedOnes(tx, rows.map((f) => f.teamCalendarId));
    return rows.map((f) => ref(f, closed.has(f.teamCalendarId ?? "")));
  };
  const ref = (f: FileRow, closed: boolean): EntityRef => ({ kind: "file", id: f.id, title: f.name, detail: f.ownerId ? "Only you" : f.channelId ? "From a private conversation" : f.teamCalendarId ? "From a team calendar" : undefined, isPrivate: f.ownerId !== null || f.channelId !== null || closed, href: `/files/${f.id}` });

  core.register({
    kind: "file",
    resolve: async (tx, s, ids) => refs(tx, await tx.select().from(files).where(and(visible(s), inArray(files.id, ids)))),
    search: async (s, q, limit) => refs(db, await db.select().from(files).where(and(visible(s), or(ilike(files.name, like(q)), says(q)))).orderBy(sql`${files.name} ILIKE ${like(q)} DESC`, desc(files.updatedAt)).limit(limit)),
  });
  // Folders can be favourites. They aren't searched for, so nothing offers to mention one.
  core.register({
    kind: "folder",
    resolve: async (tx, s, ids) => (await tx.select().from(folders).where(and(visibleFolder(s), inArray(folders.id, ids)))).map((f) => ({ kind: "folder", id: f.id, title: f.name, detail: f.ownerId ? "Only you" : undefined, isPrivate: f.ownerId !== null, href: `/files?folder=${f.id}` })),
  });

  async function audience(tx: Tx, f: Pick<FileRow, "ownerId" | "channelId" | "teamCalendarId">): Promise<string[] | undefined> {
    if (f.ownerId) return [f.ownerId];
    if (f.channelId) return (await tx.select({ id: channelMembers.userId }).from(channelMembers).where(eq(channelMembers.channelId, f.channelId))).map((m) => m.id);
    return f.teamCalendarId ? peopleIn(tx, f.teamCalendarId) : undefined;
  }
  async function lock(tx: Tx, s: Session, id: string): Promise<FileRow> {
    const [f] = await tx.select().from(files).where(and(eq(files.id, id), visible(s))).for("update");
    if (!f) throw notFound();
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
  /** A folder and everything below it that `also` goes for, locked. */
  async function tree(tx: Tx, id: string, also: SQL | undefined): Promise<FolderRow[]> {
    const all: FolderRow[] = [];
    for (let level = [id]; level.length; ) {
      const rows = await tx.select().from(folders).where(all.length ? and(inArray(folders.parentId, level), also) : inArray(folders.id, level)).for("update");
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

  /** Says how much is really stored, as counting along the way can go wrong. */
  async function recount(): Promise<void> {
    const { rows } = await db.execute<{ id: string; bytes: number }>(sql`
      SELECT id, sum(size)::float8 AS bytes FROM (
        SELECT f.workspace_id AS id, v.size FROM ${fileVersions} v JOIN ${files} f ON f.id = v.file_id
        UNION ALL SELECT n.workspace_id, i.size FROM ${canvasImages} i JOIN ${notes} n ON n.id = i.canvas_id
        UNION ALL SELECT workspace_id, size FROM ${fileLeftovers}) AS kept GROUP BY 1`);
    for (const w of rows) await billing.setUsage(w.id, "files", "storage_bytes", w.bytes);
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

  /** How many times reading each file for searching has failed, since the worker started. */
  const failed = new Map<string, number>();

  /** Deletes files for good, and lists what they leave in storage. Returns where that is. */
  async function destroy(tx: Tx, gone: FileRow[]): Promise<string[]> {
    const keys: string[] = [];
    for (let i = 0; i < gone.length; i += AT_ONCE) {
      const from = new Map(gone.slice(i, i + AT_ONCE).map((f) => [f.id, f.workspaceId]));
      const ids = [...from.keys()];
      const versions = await tx.select().from(fileVersions).where(inArray(fileVersions.fileId, ids));
      for (let j = 0; j < versions.length; j += AT_ONCE) await tx.insert(fileLeftovers).values(versions.slice(j, j + AT_ONCE).map((v) => ({ storageKey: v.storageKey, workspaceId: from.get(v.fileId)!, size: v.size })));
      await core.forget(tx, "file", ids);
      await tx.delete(files).where(inArray(files.id, ids));
      for (const v of versions) keys.push(v.storageKey);
    }
    return keys;
  }
  /** Deletes folders for good. Whatever else was in them, put in the trash by itself, is let go of first. */
  async function destroyFolders(tx: Tx, all: string[]): Promise<void> {
    if (!all.length) return;
    if (all.length > AT_ONCE) await destroyFolders(tx, all.slice(AT_ONCE));
    const ids = all.slice(0, AT_ONCE);
    await tx.update(files).set({ folderId: null }).where(inArray(files.folderId, ids));
    await tx.update(folders).set({ parentId: null }).where(inArray(folders.parentId, ids));
    await core.forget(tx, "folder", ids);
    await tx.delete(folders).where(inArray(folders.id, ids));
  }
  /** Where something from the trash goes: where it was, or the top if that's gone or is for other people now. */
  async function backTo(tx: Tx, s: Session, folderId: string | null, ownerId: string | null): Promise<string | null> {
    if (!folderId) return null;
    const [f] = await tx.select().from(folders).where(and(eq(folders.id, folderId), visibleFolder(s))).for("share");
    return f && f.ownerId === ownerId ? f.id : null;
  }
  /** Removes what deleted files left in storage. What can't be removed now stays on the list for the worker. */
  async function tidy(keys?: string[]): Promise<void> {
    // Pictures taken off a canvas are kept for as long as anything in the trash.
    if (!keys) await db.transaction((tx) => leaveImages(tx, lt(canvasImages.unusedSince, new Date(Date.now() - TRASH_DAYS * 86_400_000))));
    const left = await db.select().from(fileLeftovers).where(keys ? inArray(fileLeftovers.storageKey, keys.slice(0, 1000)) : undefined).orderBy(asc(fileLeftovers.createdAt)).limit(1000);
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

  /** What's stored, or only its first `most` bytes. */
  async function read(key: string, most = Infinity): Promise<Uint8Array> {
    const object = await storage.getObject(key);
    if (!object) throw new TeamError("not_found", "The file is missing from storage.");
    const parts: Buffer[] = [];
    let size = 0;
    // Stopping early closes the stream.
    for await (const part of object.body) {
      parts.push(part as Buffer);
      size += (part as Buffer).length;
      if (size >= most) break;
    }
    const all = Buffer.concat(parts);
    return all.length > most ? all.subarray(0, most) : all;
  }
  /** The words in a file, for searching, or null if there are none to be had. */
  async function wordsIn(f: { storageKey: string; mimeType: string; size: number; name: string }): Promise<string | null> {
    const kind = previewKind(f.mimeType, f.name);
    if (!kind || kind === "image" || kind === "pdf") return null;
    if (kind === "office") {
      const doc = f.size > OFFICE_BYTES ? null : readOffice(await read(f.storageKey));
      return doc && officeText(doc.parts);
    }
    return readText(await read(f.storageKey, READ_BYTES), f.size > READ_BYTES);
  }
  const opened = (tx: Tx, s: Session, fileId: string) => {
    const openedAt = new Date();
    return tx.insert(fileOpens).values({ workspaceId: s.workspaceId, userId: s.user.id, fileId, openedAt }).onConflictDoUpdate({ target: [fileOpens.userId, fileOpens.fileId], set: { openedAt } });
  };

  async function place(tx: Tx, s: Session, to: Pick<Upload, "folderId" | "home" | "noteId" | "rowId" | "taskId">): Promise<Pick<FileRow, "folderId" | "ownerId" | "channelId" | "noteId" | "taskId" | "teamCalendarId">> {
    if (to.noteId) {
      // Held, so it can't be made private at the same moment and leave this file behind.
      const [n] = await tx.select().from(notes).where(and(eq(notes.id, to.noteId), eq(notes.workspaceId, s.workspaceId), isNull(notes.deletedAt), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id)))).for("share");
      if (!n) throw new TeamError("not_found", "That note doesn't exist, or you can't see it.");
      return { folderId: null, ownerId: n.isPrivate ? n.createdBy : null, channelId: null, noteId: n.isPrivate ? null : n.id, taskId: null, teamCalendarId: null };
    }
    if (to.rowId) {
      // Held for the same reason. Whoever it's only shared with can't add to it.
      const [r] = await tx
        .select({ isPrivate: databases.isPrivate, createdBy: databases.createdBy })
        .from(tableRows)
        .innerJoin(databases, eq(databases.id, tableRows.databaseId))
        .where(and(eq(tableRows.id, to.rowId), eq(databases.workspaceId, s.workspaceId), isNull(tableRows.deletedAt), isNull(databases.deletedAt), or(eq(databases.isPrivate, false), eq(databases.createdBy, s.user.id))))
        .for("share", { of: databases });
      if (!r) throw new TeamError("not_found", "That row doesn't exist, or you can't change it.");
      return { folderId: null, ownerId: r.isPrivate ? r.createdBy : null, channelId: null, noteId: null, taskId: null, teamCalendarId: null };
    }
    if (to.taskId) {
      // Held for the same reason.
      const [t] = await tx.select().from(tasks).where(and(eq(tasks.id, to.taskId), visibleTasks(s))).for("share");
      if (!t) throw new TeamError("not_found", "That task doesn't exist, or you can't see it.");
      return { folderId: null, ownerId: t.isPrivate ? t.createdBy : null, channelId: null, noteId: null, taskId: t.id, teamCalendarId: null };
    }
    if (to.folderId) return { folderId: to.folderId, ownerId: (await mustSeeFolder(tx, s, to.folderId, "share")).ownerId, channelId: null, noteId: null, taskId: null, teamCalendarId: null };
    if (!to.home || to.home === "shared") return { folderId: null, ownerId: null, channelId: null, noteId: null, taskId: null, teamCalendarId: null };
    if (to.home === "private") return { folderId: null, ownerId: s.user.id, channelId: null, noteId: null, taskId: null, teamCalendarId: null };
    const [c] = await tx
      .select()
      .from(channels)
      .where(and(eq(channels.id, to.home), eq(channels.workspaceId, s.workspaceId), or(eq(channels.type, "public"), exists(db.select({ x: sql`1` }).from(channelMembers).where(and(eq(channelMembers.channelId, channels.id), eq(channelMembers.userId, s.user.id)))))));
    if (!c) throw new TeamError("not_found", "That conversation doesn't exist, or you're not in it.");
    // Everyone can read a public channel, so its files are everyone's too.
    return { folderId: null, ownerId: null, channelId: c.type === "public" ? null : c.id, noteId: null, taskId: null, teamCalendarId: null };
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
        await opened(tx, s, id);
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
        await opened(tx, s, f!.id);
        await after?.(tx, f!);
        await core.emit(tx, s, "files", f!.id, await audience(tx, f!));
        return f!;
      }),
    );
    return { file: saved, overLimit };
  }

  /** Something others can see can't be taken from them by anyone but the person who added it. */
  function mayHide(s: Session, things: { createdBy: string }[]) {
    if (things.some((t) => t.createdBy !== s.user.id)) throw new TeamError("invalid", "Only the person who added something can change who sees it.");
  }
  const allowRemove = (s: Session, things: { createdBy: string }[]) => {
    if (things.some((t) => t.createdBy !== s.user.id)) core.allow(s, "admin");
  };

  /** Something in the trash by itself, for whoever could have put it there. */
  async function lockTrashed(tx: Tx, s: Session, id: string): Promise<FileRow> {
    const [f] = await tx.select().from(files).where(and(eq(files.id, id), allowed(s), isNotNull(files.deletedAt), isNull(files.deletedWith))).for("update");
    if (!f) throw new TeamError("not_found", "That isn't in the trash any more.");
    allowRemove(s, [f]);
    return f;
  }
  async function lockTrashedFolder(tx: Tx, s: Session, id: string): Promise<FolderRow> {
    const [f] = await tx.select().from(folders).where(and(eq(folders.id, id), allowedFolder(s), isNotNull(folders.deletedAt), isNull(folders.deletedWith))).for("update");
    if (!f) throw new TeamError("not_found", "That isn't in the trash any more.");
    allowRemove(s, [f]);
    return f;
  }

  const byName = [asc(sql`lower(${files.name})`), asc(files.createdAt), asc(files.id)];
  function order(s: Session, sort: FileSort | undefined, down: boolean): SQL[] {
    if (!sort) return byName;
    const people = [...core.members(s)].sort((a, b) => a.user.name.localeCompare(b.user.name)).map((m) => m.user.id);
    const by = {
      name: sql`lower(${files.name})`,
      updated: sql`${files.updatedAt}`,
      size: sql`${files.size}`,
      type: sql`lower(coalesce(substring(${files.name} from '\\.([A-Za-z0-9]{1,12})$'), ''))`,
      // People who have left come last.
      owner: sql`array_position(array[${sql.join(people.map((p) => sql`${p}`), sql`, `)}]::text[], ${files.createdBy})`,
    }[sort];
    return [down ? sql`${by} DESC NULLS LAST` : sql`${by} ASC NULLS LAST`, ...byName];
  }

  const service = {
    /** What's in a folder, or at the top of a space. With `q`, every file whose name or words match. */
    async list(session: Session | null, query: FileQuery = {}) {
      const s = core.allow(session, "viewer");
      const path: FolderRow[] = [];
      for (let id = query.folderId ?? null; id; id = path[0]!.parentId) path.unshift(await mustSeeFolder(db, s, id));
      const folder = path.at(-1) ?? null;
      const space: FileSpace = folder ? (folder.ownerId ? "private" : "shared") : (query.space ?? "shared");
      const mine = space === "private" ? s.user.id : null;
      const q = query.q?.trim() ?? "";
      const searching = !!q;
      const show = searching || folder ? undefined : query.show;
      const starred = (kind: "file" | "folder", id: typeof files.id | typeof folders.id) => exists(db.select({ x: sql`1` }).from(favourites).where(and(eq(favourites.workspaceId, s.workspaceId), eq(favourites.userId, s.user.id), eq(favourites.kind, kind), eq(favourites.entityId, id))));
      const where = searching
        ? or(ilike(files.name, like(q)), says(q))
        : show === "starred"
          ? starred("file", files.id)
        : space === "chats"
          ? isNotNull(files.channelId)
          : and(isNull(files.channelId), folder ? eq(files.folderId, folder.id) : and(isNull(files.folderId), mine ? eq(files.ownerId, mine) : isNull(files.ownerId)));
      const [subfolders, rows] = await Promise.all([
        searching || show === "recent" || (space === "chats" && !show)
          ? []
          : db
              .select()
              .from(folders)
              .where(and(visibleFolder(s), show ? starred("folder", folders.id) : folder ? eq(folders.parentId, folder.id) : and(isNull(folders.parentId), mine ? eq(folders.ownerId, mine) : isNull(folders.ownerId))))
              .orderBy(query.desc && (query.sort ?? "name") === "name" ? desc(sql`lower(${folders.name})`) : asc(sql`lower(${folders.name})`)),
        show === "recent"
          ? db.select({ f: files }).from(fileOpens).innerJoin(files, eq(files.id, fileOpens.fileId)).where(and(eq(fileOpens.workspaceId, s.workspaceId), eq(fileOpens.userId, s.user.id), visible(s))).orderBy(...(query.sort ? order(s, query.sort, !!query.desc) : [desc(fileOpens.openedAt), asc(files.id)])).limit(RECENT).then((r) => r.map((x) => x.f))
          : db.select().from(files).where(and(visible(s), where)).orderBy(...order(s, query.sort, !!query.desc)).limit(500),
      ]);
      // Only read for files this person has just been found to see.
      const unsaid = searching ? rows.filter((f) => !f.name.toLowerCase().includes(q.toLowerCase())).map((f) => f.id).slice(0, QUOTED) : [];
      const at = sql<number>`greatest(1, position(lower(${q}) in lower(${fileTexts.text})) - 200)`;
      const quotes = new Map(unsaid.length ? (await db.select({ id: fileTexts.fileId, near: sql<string>`substring(${fileTexts.text} from ${at}::int for ${q.length + 400})` }).from(fileTexts).where(inArray(fileTexts.fileId, unsaid))).map((r) => [r.id, around(r.near, q) ?? undefined]) : []);
      return { space, folder, path, folders: subfolders, files: rows.map((f): FileItem => ({ ...f, updatedByName: core.nameOf(s, f.updatedBy)!, createdByName: core.nameOf(s, f.createdBy)!, says: quotes.get(f.id) })) };
    },

    /** Remembers that this person opened a file, for their recent ones. */
    async open(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.transaction(async (tx) => {
        const [f] = await tx.select({ id: files.id }).from(files).where(and(eq(files.id, id), visible(s))).for("share");
        if (f) await opened(tx, s, id);
      });
    },

    /** What a text, Markdown, CSV or Office file says, or null if it can't be read here. It's all plain words: nothing in it is ever run. */
    async shown(session: Session | null, id: string, number?: number): Promise<FileShown | null> {
      const f = await service.content(session, id, number);
      const kind: PreviewKind | null = previewKind(f.mimeType, f.name);
      if (!kind || kind === "image" || kind === "pdf") return null;
      if (kind === "office") {
        const doc = f.size > OFFICE_BYTES ? null : readOffice(await read(f.storageKey));
        return doc?.parts.length ? { kind, ...doc } : null;
      }
      const cut = f.size > SHOW_BYTES;
      const text = readText(await read(f.storageKey, SHOW_BYTES), cut);
      if (text === null) return null;
      if (kind !== "table") return { kind, text, cut };
      // The last line may have been cut in the middle.
      const rows = parseCsv(cut ? text.slice(0, text.lastIndexOf("\n") + 1) : text);
      return rows ? { kind, rows: rows.slice(0, SHOW_ROWS).map((r) => r.slice(0, SHOW_COLUMNS)), cut: cut || rows.length > SHOW_ROWS || rows.some((r) => r.length > SHOW_COLUMNS) } : { kind: "text", text, cut };
    },

    /** Moves several files and folders, or puts them in the trash, each by itself, and says which couldn't be. */
    async several(session: Session | null, items: FileTarget[], what: { to: { folderId?: string | undefined; home?: "shared" | "private" | undefined } } | "remove"): Promise<Several> {
      const s = core.allow(session, "editor");
      const all = items.filter((x, i) => (x.kind === "file" || x.kind === "folder") && items.findIndex((y) => y.kind === x.kind && y.id === x.id) === i);
      if (all.length > SEVERAL) throw new TeamError("invalid", `Choose ${SEVERAL} things at most.`);
      const names = await core.resolve(s, all);
      const out: Several = { done: 0, failed: [] };
      for (const x of all)
        try {
          if (what === "remove") await (x.kind === "file" ? service.remove(s, x.id) : service.removeFolder(s, x.id));
          else await (x.kind === "file" ? service.move(s, x.id, what.to) : service.moveFolder(s, x.id, what.to));
          out.done++;
        } catch (e) {
          if (!(e instanceof TeamError || e instanceof AccessDenied)) console.error("Several files:", e);
          out.failed.push({ ...x, name: names.get(`${x.kind}:${x.id}`)?.title ?? "Something", error: e instanceof TeamError || e instanceof AccessDenied ? e.message : "Something went wrong. Try again." });
        }
      return out;
    },

    /** What goes in a zip of these files and folders, or of all this person can see, and what can't. */
    async gather(session: Session | null, chosen: FileTarget[] | "all"): Promise<{ entries: ZipEntry[]; failed: Several["failed"] }> {
      const s = core.allow(session, "viewer");
      const all = chosen === "all";
      const items = all ? [] : chosen;
      const ids = (kind: FileTarget["kind"]) => [...new Set(items.filter((x) => x.kind === kind).map((x) => x.id))];
      if (items.length > SEVERAL) throw new TeamError("invalid", `Choose ${SEVERAL} things at most.`);
      const [wantFiles, wantFolders] = [ids("file"), ids("folder")];
      const tops = all ? await db.select().from(folders).where(and(visibleFolder(s), isNull(folders.parentId))) : wantFolders.length ? await db.select().from(folders).where(and(visibleFolder(s), inArray(folders.id, wantFolders))) : [];
      const taken = new Map<string, Set<string>>();
      const name = (dir: string, wanted: string) => {
        const own = taken.get(dir) ?? new Set<string>();
        taken.set(dir, own);
        return `${dir}${freeName(cleanFileName(wanted), own)}`;
      };
      const place = new Map<string | null, string>([[null, ""]]);
      for (const f of tops) place.set(f.id, `${name("", f.name)}/`);
      for (let level = tops.map((f) => f.id); level.length; ) {
        // One that's been chosen itself is there already.
        const below = (await db.select().from(folders).where(and(visibleFolder(s), inArray(folders.parentId, level)))).filter((f) => !place.has(f.id));
        for (const f of below) place.set(f.id, `${name(place.get(f.parentId)!, f.name)}/`);
        level = below.map((f) => f.id);
      }
      const inFolders = [...place.keys()].filter((x) => x !== null);
      const rows = await db
        .select({ f: files, storageKey: fileVersions.storageKey })
        .from(files)
        .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.number, files.version)))
        .where(and(visible(s), all ? undefined : or(wantFiles.length ? inArray(files.id, wantFiles) : undefined, inFolders.length ? inArray(files.folderId, inFolders) : undefined) ?? sql`false`))
        .orderBy(...byName)
        .limit(ZIP.files + 1);
      if (rows.length > ZIP.files || rows.reduce((n, r) => n + r.f.size, 0) > ZIP.bytes) throw new TeamError("invalid", `That's too much for one download. It can have ${ZIP.files.toLocaleString("en-GB")} files and ${ZIP.bytes / 1_000_000_000} GB at most.`);
      const found = new Set([...rows.map((r) => r.f.id), ...tops.map((f) => f.id)]);
      return {
        entries: rows.map(({ f, storageKey }) => ({ path: name(place.get(f.folderId) ?? "", f.name), at: f.updatedAt, open: async () => (await storage.getObject(storageKey))?.body ?? null })),
        failed: items.filter((x) => !found.has(x.id)).map((x) => ({ ...x, name: "Something", error: x.kind === "file" ? notFound().message : noFolder().message })),
      };
    },

    /** For the worker: reads new files, so what they say can be found. Returns how many. */
    async index(limit = 20): Promise<number> {
      const waiting = await db
        .select({ id: files.id, name: files.name, version: files.version, storageKey: fileVersions.storageKey, mimeType: fileVersions.mimeType, size: fileVersions.size })
        .from(files)
        .innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.number, files.version)))
        .where(sql`${files.readVersion} IS DISTINCT FROM ${files.version}`)
        .orderBy(desc(files.updatedAt))
        .limit(limit);
      for (const f of waiting) {
        let words: string | null = null;
        try {
          words = await wordsIn(f);
          failed.delete(f.storageKey);
        } catch (e) {
          console.error("Couldn't read a file to search it:", e);
          // Storage may be back soon. After a few times it's marked as read, so one that can't be isn't tried forever.
          const times = (failed.get(f.storageKey) ?? 0) + 1;
          failed.set(f.storageKey, times);
          if (times < TRIES) continue;
          failed.delete(f.storageKey);
        }
        const text = words?.replaceAll("\0", "").slice(0, SEARCHED).trim();
        await db.transaction(async (tx) => {
          // A newer version may have come while this one was being read. That one's turn comes next.
          const [still] = await tx.update(files).set({ readVersion: f.version }).where(and(eq(files.id, f.id), eq(files.version, f.version))).returning({ id: files.id });
          if (!still) return;
          if (text) await tx.insert(fileTexts).values({ fileId: f.id, text }).onConflictDoUpdate({ target: fileTexts.fileId, set: { text } });
          else await tx.delete(fileTexts).where(eq(fileTexts.fileId, f.id));
        });
      }
      return waiting.length;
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

    /** Those of these files that are pictures small enough to show in place, and that this person may see. */
    async pictures(session: Session | null, ids: string[]): Promise<Map<string, { id: string; name: string; version: number }>> {
      const s = core.allow(session, "viewer");
      if (!ids.length) return new Map();
      const rows = await db.select().from(files).where(and(visible(s), inArray(files.id, [...new Set(ids)]), lte(files.size, SHOWN_IN_PLACE)));
      return new Map(rows.filter((f) => isImage(f.mimeType)).map((f) => [f.id, { id: f.id, name: f.name, version: f.version }]));
    },

    /**
     * Copies files that belong to one private conversation into another place, which its people can see. Returns the copy of
     * each. Whoever asks could have downloaded them and added them there. Files from anywhere else are left out.
     */
    async copyFrom(session: Session | null, ids: string[], from: string, to: string): Promise<Map<string, string>> {
      const s = core.allow(session, "editor");
      const out = new Map<string, string>();
      if (!ids.length) return out;
      const rows = await db.select({ f: files, storageKey: fileVersions.storageKey }).from(files).innerJoin(fileVersions, and(eq(fileVersions.fileId, files.id), eq(fileVersions.number, files.version))).where(and(visible(s), eq(files.channelId, from), inArray(files.id, ids)));
      if (rows.length > COPIES) throw new TeamError("invalid", `Up to ${COPIES} files can be forwarded at once.`);
      try {
        for (const { f, storageKey } of rows) out.set(f.id, (await add(s, { name: f.name, bytes: await read(storageKey), home: to })).file.id);
      } catch (e) {
        await service.takeBack(s, [...out.values()]);
        throw e;
      }
      return out;
    },
    /** Removes copies nobody has been told about, for good. Also when whoever made them can't see where they went any more. */
    async takeBack(s: Session, ids: string[]): Promise<void> {
      if (!ids.length) return;
      const keys = await db.transaction(async (tx) => destroy(tx, await tx.select().from(files).where(and(eq(files.workspaceId, s.workspaceId), eq(files.createdBy, s.user.id), inArray(files.id, ids))).for("update")));
      await tidy(keys);
    },

    async upload(session: Session | null, input: Upload): Promise<{ file: FileRow; overLimit: boolean }> {
      return add(core.allow(session, "editor"), input);
    },

    /** Keeps a picture for a canvas this person may change. It's on it once the canvas says so. */
    async addCanvasImage(session: Session | null, canvasId: string, bytes: Uint8Array): Promise<{ id: string; overLimit: boolean }> {
      const s = core.allow(session, "editor");
      const canvas = { kind: "canvas", id: canvasId };
      const mayChange = async (tx: Tx) => {
        await core.mustSee(s, canvas, tx);
        const ownerId = await core.ownerOf(tx, s, canvas);
        if (ownerId && ownerId !== s.user.id) throw new TeamError("invalid", `This canvas was shared with you to read. Only ${core.nameOf(s, ownerId)} can change it.`);
        const [n] = await tx.select({ n: countOf() }).from(canvasImages).where(eq(canvasImages.canvasId, canvasId));
        if (n!.n >= CANVAS_LIMITS.images) throw new TeamError("invalid", `A canvas can have ${CANVAS_LIMITS.images} images at most.`);
      };
      await mayChange(db);
      if (bytes.byteLength > CANVAS_LIMITS.image) throw new TeamError("invalid", `That image is too big. It can be up to ${CANVAS_LIMITS.image / 1_000_000} MB.`);
      if (!isImage(sniffType(bytes) ?? "")) throw new TeamError("invalid", "Images can be PNG, JPEG, GIF or WebP.");
      const { saved, overLimit } = await store(s, bytes, "That image", (v) =>
        db.transaction(async (tx) => {
          await mayChange(tx);
          const id = newId("img");
          await tx.insert(canvasImages).values({ id, canvasId, ...v, createdBy: s.user.id, createdAt: new Date() });
          return id;
        }),
      );
      return { id: saved, overLimit };
    },

    /** Where a canvas's picture is, for whoever can see that canvas now. */
    async canvasImage(session: Session | null, canvasId: string, id: string): Promise<{ storageKey: string; mimeType: string; size: number }> {
      const s = core.allow(session, "viewer");
      await core.mustSee(s, { kind: "canvas", id: canvasId });
      const [i] = await db.select({ storageKey: canvasImages.storageKey, mimeType: canvasImages.mimeType, size: canvasImages.size }).from(canvasImages).where(and(eq(canvasImages.id, id), eq(canvasImages.canvasId, canvasId)));
      if (!i) throw new TeamError("not_found", "That image isn't on this canvas.");
      return i;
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
        // What it's called says how it's read, so it's read again.
        await tx.update(files).set({ name: clean, readVersion: null, updatedBy: s.user.id, updatedAt: new Date() }).where(eq(files.id, id));
        await core.emit(tx, s, "files", id, await audience(tx, f));
        await core.tellFavourites(tx, s, "file", [id]);
      });
    },

    /** Moves a file to a folder, or to the top of "shared" or "private". Who sees it changes to match. */
    async move(session: Session | null, id: string, to: { folderId?: string | undefined; home?: "shared" | "private" | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        // The folder first, as moving and deleting folders do: the other way round, each could wait for the other.
        const next = await place(tx, s, to);
        const f = await lock(tx, s, id);
        const before = await audience(tx, f);
        // Out of a private conversation or a team calendar counts too: it wasn't only this person's to share.
        if (f.channelId || (f.teamCalendarId && before) || (!f.ownerId && next.ownerId)) mayHide(s, [f]);
        await tx.update(files).set(next).where(eq(files.id, id));
        await core.emit(tx, s, "files", id, next.ownerId ? before : undefined);
      });
    },

    /** Puts a file in the trash. Whoever added it can, and admins. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const f = await lock(tx, s, id);
        allowRemove(s, [f]);
        await tx.update(files).set({ deletedAt: new Date(), deletedBy: s.user.id, deletedWith: null }).where(eq(files.id, id));
        await core.hush(tx, s, "file", [id]);
        await core.tellFavourites(tx, s, "file", [id]);
        await core.emit(tx, s, "files", id, await audience(tx, f));
      });
    },

    /** Files and folders in the trash that this person may put back, by themselves and not those that went with a folder. */
    async trashed(session: Session | null): Promise<Trashed[]> {
      const s = core.allow(session, "viewer");
      if (!core.canStill(s.workspaceId, s.user.id, "editor")) return [];
      const admin = core.isAdmin(s);
      const [gone, dirs] = await Promise.all([
        db.select().from(files).where(and(allowed(s), isNotNull(files.deletedAt), isNull(files.deletedWith), admin ? undefined : eq(files.createdBy, s.user.id))).orderBy(desc(files.deletedAt)).limit(500),
        db.select().from(folders).where(and(allowedFolder(s), isNotNull(folders.deletedAt), isNull(folders.deletedWith), admin ? undefined : eq(folders.createdBy, s.user.id))).orderBy(desc(folders.deletedAt)).limit(500),
      ]);
      const along = new Map<string, number>();
      const ids = dirs.map((f) => f.id);
      if (ids.length)
        for (const t of [files, folders]) for (const r of await db.select({ id: t.deletedWith, n: countOf() }).from(t).where(inArray(t.deletedWith, ids)).groupBy(t.deletedWith)) along.set(r.id!, (along.get(r.id!) ?? 0) + r.n);
      const item = (kind: "file" | "folder", f: FileRow | FolderRow, isPrivate: boolean): Trashed => ({ kind, id: f.id, title: f.name, isPrivate, deletedAt: f.deletedAt!, deletedByName: core.nameOf(s, f.deletedBy), along: along.get(f.id) ?? 0 });
      return [...gone.map((f) => item("file", f, !!(f.ownerId || f.channelId || f.teamCalendarId))), ...dirs.map((f) => item("folder", f, !!f.ownerId))];
    },
    /** Takes a file out of the trash, to where it was if that's still there. */
    async putBack(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const f = await lockTrashed(tx, s, id);
        await tx.update(files).set({ deletedAt: null, deletedBy: null, folderId: await backTo(tx, s, f.folderId, f.ownerId) }).where(eq(files.id, id));
        await core.tellFavourites(tx, s, "file", [id]);
        await core.emit(tx, s, "files", id, await audience(tx, f));
      });
    },
    /** Deletes a file in the trash for good, with its versions. */
    async erase(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const keys = await db.transaction(async (tx) => {
        const f = await lockTrashed(tx, s, id);
        const to = await audience(tx, f);
        const left = await destroy(tx, [f]);
        await core.emit(tx, s, "files", id, to);
        return left;
      });
      if (keys.length) await tidy(keys);
    },
    async putBackFolder(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const f = await lockTrashedFolder(tx, s, id);
        const parentId = await backTo(tx, s, f.parentId, f.ownerId);
        const back = { deletedAt: null, deletedBy: null, deletedWith: null };
        await tx.update(folders).set({ ...back, parentId }).where(eq(folders.id, id));
        await tx.update(folders).set(back).where(eq(folders.deletedWith, id));
        await tx.update(files).set(back).where(eq(files.deletedWith, id));
        await core.tellFavourites(tx, s, "folder", [id]);
        await core.emit(tx, s, "files", undefined, f.ownerId ? [f.ownerId] : undefined);
      });
    },
    /** Deletes a folder in the trash for good, with what went there with it. Someone else's files in it need an admin. */
    async eraseFolder(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const keys = await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const f = await lockTrashedFolder(tx, s, id);
        const below = await tx.select().from(folders).where(eq(folders.deletedWith, id)).for("update");
        const inside = await tx.select().from(files).where(eq(files.deletedWith, id)).for("update");
        allowRemove(s, [f, ...below, ...inside]);
        const left = await destroy(tx, inside);
        await destroyFolders(tx, [id, ...below.map((x) => x.id)]);
        await core.emit(tx, s, "files", undefined, f.ownerId ? [f.ownerId] : undefined);
        return left;
      });
      if (keys.length) await tidy(keys);
    },
    /** For the worker: deletes for good what went to the trash before then. Its content goes from storage with it, or as soon as storage allows. */
    async sweep(before: Date): Promise<void> {
      // Some at a time, each finished by itself, so there can't be too many to ever get through.
      for (let n = AT_ONCE; n === AT_ONCE; ) {
        const keys = await db.transaction(async (tx) => {
          const old = await tx.select().from(files).where(lt(files.deletedAt, before)).orderBy(asc(files.id)).limit(AT_ONCE).for("update", { skipLocked: true });
          n = old.length;
          return destroy(tx, old);
        });
        if (keys.length) await tidy(keys);
      }
      for (let n = AT_ONCE; n === AT_ONCE; )
        await db.transaction(async (tx) => {
          const dirs = await tx.select({ id: folders.id }).from(folders).where(lt(folders.deletedAt, before)).orderBy(asc(folders.id)).limit(AT_ONCE).for("update", { skipLocked: true });
          n = dirs.length;
          await destroyFolders(tx, dirs.map((f) => f.id));
        });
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
        await core.tellFavourites(tx, s, "folder", [id]);
        await core.emit(tx, s, "files", undefined, f.ownerId ? [f.ownerId] : undefined);
      });
    },

    /** Moves a folder with everything in it. */
    async moveFolder(session: Session | null, id: string, to: { folderId?: string | undefined; home?: "shared" | "private" | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const folder = await mustSeeFolder(tx, s, id);
        // What's in the trash stays as it was, and goes to the top if it's put back.
        const all = await tree(tx, id, isNull(folders.deletedAt));
        if (to.folderId && all.some((f) => f.id === to.folderId)) throw new TeamError("invalid", "A folder can't go inside itself.");
        const parent = to.folderId ? await mustSeeFolder(tx, s, to.folderId, "share") : null;
        const ownerId = parent ? parent.ownerId : to.home === "private" ? s.user.id : null;
        const ids = all.map((f) => f.id);
        if (!folder.ownerId && ownerId) mayHide(s, [...all, ...(await tx.select({ createdBy: files.createdBy }).from(files).where(and(inArray(files.folderId, ids), isNull(files.deletedAt))))]);
        await tx.update(folders).set({ parentId: parent?.id ?? null }).where(eq(folders.id, id));
        await tx.update(folders).set({ ownerId }).where(inArray(folders.id, ids));
        await tx.update(files).set({ ownerId }).where(and(inArray(files.folderId, ids), isNull(files.deletedAt)));
        await core.emit(tx, s, "files", undefined, folder.ownerId && ownerId ? [ownerId] : undefined);
      });
    },

    /** Puts a folder and everything in it in the trash. Someone else's files in it need an admin. */
    async removeFolder(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const folder = await mustSeeFolder(tx, s, id);
        // What was in the trash before it stays there by itself.
        const all = await tree(tx, id, isNull(folders.deletedAt));
        const ids = all.map((f) => f.id);
        const inside = await tx.select().from(files).where(and(inArray(files.folderId, ids), isNull(files.deletedAt))).for("update");
        allowRemove(s, [...all, ...inside]);
        const gone = { deletedAt: new Date(), deletedBy: s.user.id };
        const fileIds = inside.map((f) => f.id);
        if (fileIds.length) await tx.update(files).set({ ...gone, deletedWith: id }).where(inArray(files.id, fileIds));
        await tx.update(folders).set({ ...gone, deletedWith: sql`case when ${folders.id} = ${id} then null else ${id} end` }).where(inArray(folders.id, ids));
        await core.hush(tx, s, "file", fileIds);
        await core.tellFavourites(tx, s, "file", fileIds);
        await core.tellFavourites(tx, s, "folder", ids);
        await core.emit(tx, s, "files", undefined, folder.ownerId ? [folder.ownerId] : undefined);
      });
    },

    /** For the worker: finishes deletions that storage didn't manage at the time. */
    tidy: () => tidy(),
    recount,

    /** Bytes the workspace's files take up, every version included. */
    async used(session: Session | null): Promise<number> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ n: sql<string>`coalesce(sum(${fileVersions.size}), 0)` }).from(fileVersions).innerJoin(files, eq(files.id, fileVersions.fileId)).where(eq(files.workspaceId, s.workspaceId));
      return Number(r!.n);
    },
  };
  return service;
}
