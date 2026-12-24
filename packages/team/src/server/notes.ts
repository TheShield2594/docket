/**
 * Notes and canvases, which several people can work in at once. Each is a Yjs
 * document: every edit is a small update that merges in any order, so nobody's
 * work is lost and edits made offline join in later. What it says as plain text
 * is kept beside it. A note is one text; a canvas is a map of items (`canvas.ts`).
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, desc, eq, gt, ilike, inArray, or, sql } from "drizzle-orm";
import * as Y from "yjs";
import { CANVAS_LIMITS, canvasText, itemsOf, readItems } from "../canvas";
import { LIMITS, type EntityRef, type LiveTopic } from "../model";
import { outsideText } from "../text/index";
import { like, required, TeamError, type Core, type Tx } from "./core";
import { files, notes, noteUpdates, noteVersions, type NoteRow } from "./db/schema";

/** The Yjs text both ends edit. */
export const NOTE_FIELD = "body";
const COMPACT_AFTER = 100;
const VERSION_EVERY_MS = 10 * 60_000;

export const createNotes = (core: Core) => createDocuments(core, "note");
export const createCanvases = (core: Core) => createDocuments(core, "canvas");

function createDocuments(core: Core, kind: "note" | "canvas") {
  const { db } = core;
  const topic: LiveTopic = kind === "note" ? "notes" : "canvas";
  const textIn = (doc: Y.Doc) => (kind === "note" ? doc.getText(NOTE_FIELD).toString() : canvasText(readItems(doc)));
  const notFound = () => new TeamError("not_found", `That ${kind} doesn't exist, or it's private.`);
  const visible = (s: Session) => and(eq(notes.workspaceId, s.workspaceId), eq(notes.type, kind), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id), core.sharedWith(s, kind, notes.id)));
  /** A private one that's been shared can be read, but is still only its owner's to change. */
  const canChange = (s: Session, n: NoteRow) => !n.isPrivate || n.createdBy === s.user.id;
  const ref = (n: Pick<NoteRow, "id" | "title" | "isPrivate">): EntityRef => ({ kind, id: n.id, title: n.title, detail: n.isPrivate ? "Private" : undefined, isPrivate: n.isPrivate, href: `/${topic}/${n.id}` });
  const audience = async (tx: Tx, n: NoteRow) => (n.isPrivate ? [n.createdBy, ...(await core.shareAudience(tx, kind, n.id))] : undefined);

  core.register({
    kind,
    resolve: async (tx, s, ids) => (await tx.select().from(notes).where(and(visible(s), inArray(notes.id, ids)))).map(ref),
    search: async (s, q, limit) => (await db.select().from(notes).where(and(visible(s), or(ilike(notes.title, like(q)), ilike(notes.text, like(q))))).orderBy(desc(notes.updatedAt)).limit(limit)).map(ref),
    async read(tx, s, id) {
      const [n] = await tx.select().from(notes).where(and(eq(notes.id, id), visible(s)));
      return n ? { text: `${n.title}\n\n${outsideText(n.text)}` } : null;
    },
    async owner(tx, s, id) {
      const [n] = await tx.select().from(notes).where(and(eq(notes.id, id), visible(s)));
      return n?.isPrivate ? n.createdBy : null;
    },
  });

  async function lock(tx: Tx, s: Session, id: string): Promise<NoteRow> {
    const [row] = await tx.select().from(notes).where(and(eq(notes.id, id), visible(s))).for("update");
    if (!row) throw notFound();
    if (!canChange(s, row)) throw new TeamError("invalid", `This ${kind} was shared with you to read. Only ${core.nameOf(s, row.createdBy)} can change it.`);
    return row;
  }

  async function load(tx: Tx, id: string): Promise<{ doc: Y.Doc; count: number }> {
    const rows = await tx.select().from(noteUpdates).where(eq(noteUpdates.noteId, id)).orderBy(asc(noteUpdates.seq));
    const doc = new Y.Doc();
    for (const r of rows) Y.applyUpdate(doc, r.data);
    return { doc, count: rows.length };
  }

  /** Adds an update to a locked document, keeping an earlier version now and then. */
  async function append(tx: Tx, s: Session, note: NoteRow, doc: Y.Doc, count: number, update: Uint8Array, o: { /** Keeps what this replaces, however recent the last version is. */ keep?: boolean; /** Tells nobody they were mentioned. */ quiet?: boolean } = {}): Promise<number> {
    if (kind === "canvas" && (itemsOf(doc).size > CANVAS_LIMITS.items || Y.encodeStateAsUpdate(doc).byteLength > CANVAS_LIMITS.bytes)) throw new TeamError("invalid", "This canvas is full. Start another for the rest.");
    const text = textIn(doc);
    if (text.length > LIMITS.note) throw new TeamError("invalid", `This ${kind} is too long. Split it into two.`);
    const now = new Date();
    const seq = note.seq + 1;
    if (kind === "note" && text !== note.text && note.text.trim()) {
      const [latest] = await tx.select({ at: noteVersions.createdAt }).from(noteVersions).where(eq(noteVersions.noteId, note.id)).orderBy(desc(noteVersions.createdAt)).limit(1);
      if (o.keep || !latest || now.getTime() - latest.at.getTime() > VERSION_EVERY_MS)
        await tx.insert(noteVersions).values({ id: newId("ver"), noteId: note.id, text: note.text, savedAt: note.updatedAt, savedBy: note.updatedBy, createdAt: now });
    }
    if (count >= COMPACT_AFTER) {
      await tx.delete(noteUpdates).where(eq(noteUpdates.noteId, note.id));
      update = Y.encodeStateAsUpdate(doc);
    }
    await tx.insert(noteUpdates).values({ noteId: note.id, seq, data: update });
    // A canvas changes when something on it moves, too. A note's text is all there is to it.
    await tx.update(notes).set({ seq, text, ...(kind === "canvas" || text !== note.text ? { updatedAt: now, updatedBy: s.user.id } : {}) }).where(eq(notes.id, note.id));
    if (text !== note.text) await core.recordText(tx, s, { kind, id: note.id }, text, undefined, o.quiet);
    await core.emit(tx, s, topic, note.id, await audience(tx, note));
    return seq;
  }

  async function make(tx: Tx, s: Session, input: { title: string; text?: string | undefined; isPrivate?: boolean | undefined }, quiet = false): Promise<NoteRow> {
    const now = new Date();
    const [row] = await tx.insert(notes).values({ id: newId(kind === "note" ? "nte" : "cnv"), type: kind, workspaceId: s.workspaceId, title: required(input.title, "The title", LIMITS.title), isPrivate: input.isPrivate ?? false, createdBy: s.user.id, updatedBy: s.user.id, createdAt: now, updatedAt: now }).returning();
    if (input.text && kind === "note") {
      const doc = new Y.Doc();
      doc.getText(NOTE_FIELD).insert(0, input.text);
      await append(tx, s, row!, doc, 0, Y.encodeStateAsUpdate(doc), { quiet });
    } else await core.emit(tx, s, topic, row!.id, await audience(tx, row!));
    return row!;
  }

  /** What a private note used to say wasn't what its owner shared. */
  const past = (s: Session, id: string) => and(eq(notes.id, id), visible(s), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id)));

  return {
    async list(session: Session | null, q?: string) {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ id: notes.id, title: notes.title, isPrivate: notes.isPrivate, createdBy: notes.createdBy, updatedAt: notes.updatedAt, updatedBy: notes.updatedBy, start: sql<string>`left(${notes.text}, 400)` })
        .from(notes)
        .where(and(visible(s), q?.trim() ? or(ilike(notes.title, like(q)), ilike(notes.text, like(q))) : undefined))
        .orderBy(desc(notes.updatedAt))
        .limit(300);
      const shared = await core.sharedOnes(kind, rows.flatMap((r) => (r.isPrivate ? [r.id] : [])));
      return rows.map((r) => ({ ...r, isShared: shared.has(r.id), updatedByName: core.nameOf(s, r.updatedBy)! }));
    },

    async create(session: Session | null, input: { title: string; /** For a note. */ text?: string | undefined; isPrivate?: boolean | undefined }): Promise<NoteRow> {
      const s = core.allow(session, "editor");
      return db.transaction((tx) => make(tx, s, input));
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [note] = await db.select().from(notes).where(and(eq(notes.id, id), visible(s)));
      if (!note) throw notFound();
      return { note, canChange: canChange(s, note), linked: await core.linked(s, { kind, id }) };
    },

    async rename(session: Session | null, id: string, title: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        await tx.update(notes).set({ title: required(title, "The title", LIMITS.title), updatedAt: new Date(), updatedBy: s.user.id }).where(eq(notes.id, id));
        await core.emit(tx, s, topic, id, await audience(tx, note));
      });
    },

    /** Only the person who started a note can make it private or share it again. */
    async setPrivate(session: Session | null, id: string, isPrivate: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        if (note.createdBy !== s.user.id) throw new TeamError("invalid", `Only the person who started a ${kind} can change who sees it.`);
        await tx.update(notes).set({ isPrivate }).where(eq(notes.id, id));
        // Files added in it go too, unless someone has since put them in a place of their own.
        if (isPrivate && (await tx.update(files).set({ ownerId: s.user.id, noteId: null }).where(eq(files.noteId, id)).returning({ id: files.id })).length) await core.emit(tx, s, "files");
        // Everyone can see it now, or nobody else can: either way it's not shared with anyone in particular.
        await core.unshareAll(tx, kind, [id]);
        await core.emit(tx, s, topic, id);
      });
    },

    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        if (note.createdBy !== s.user.id) core.allow(s, "admin");
        await core.forget(tx, kind, [id]);
        await tx.delete(notes).where(eq(notes.id, id));
        await core.emit(tx, s, topic, id, await audience(tx, note));
      });
    },

    /** Everything after update `since`, merged into one. `since` 0 is the whole document. */
    async pull(session: Session | null, id: string, since: number): Promise<{ seq: number; update: Uint8Array | null }> {
      const s = core.allow(session, "viewer");
      const [note] = await db.select({ seq: notes.seq }).from(notes).where(and(eq(notes.id, id), visible(s)));
      if (!note) throw notFound();
      const rows = await db.select().from(noteUpdates).where(and(eq(noteUpdates.noteId, id), gt(noteUpdates.seq, since))).orderBy(asc(noteUpdates.seq));
      const last = rows.at(-1);
      return last ? { seq: last.seq, update: Y.mergeUpdates(rows.map((r) => r.data)) } : { seq: Math.max(since, note.seq), update: null };
    },

    async push(session: Session | null, id: string, update: Uint8Array): Promise<{ seq: number }> {
      const s = core.allow(session, "editor");
      if (update.byteLength > LIMITS.noteUpdate) throw new TeamError("invalid", "That change is too large to save in one go.");
      return db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        const { doc, count } = await load(tx, id);
        try {
          Y.applyUpdate(doc, update);
        } catch {
          throw new TeamError("invalid", "That change couldn't be read.");
        }
        return { seq: await append(tx, s, note, doc, count, update) };
      });
    },

    /** Passes on where someone's cursor is. Nothing is stored. */
    async presence(session: Session | null, id: string, data: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const [note] = await db.select().from(notes).where(and(eq(notes.id, id), visible(s)));
      if (!note) throw notFound();
      if (data.length > 6000) return;
      await core.emit(db, s, topic, id, await audience(db, note), data);
    },

    /** When earlier versions are from, newest first. What they say is read one at a time. */
    async versions(session: Session | null, id: string, limit = 500): Promise<{ id: string; savedAt: Date; savedBy: string; savedByName: string }[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ id: noteVersions.id, savedAt: noteVersions.savedAt, savedBy: noteVersions.savedBy })
        .from(noteVersions)
        .innerJoin(notes, eq(notes.id, noteVersions.noteId))
        .where(past(s, id))
        .orderBy(desc(noteVersions.savedAt), desc(noteVersions.createdAt))
        .limit(limit);
      return rows.map((v) => ({ ...v, savedByName: core.nameOf(s, v.savedBy)! }));
    },

    async version(session: Session | null, id: string, versionId: string): Promise<{ text: string }> {
      const s = core.allow(session, "viewer");
      const [v] = await db.select({ text: noteVersions.text }).from(noteVersions).innerJoin(notes, eq(notes.id, noteVersions.noteId)).where(and(past(s, id), eq(noteVersions.id, versionId)));
      if (!v) throw new TeamError("not_found", "That version doesn't exist.");
      return v;
    },

    /**
     * Starts a new note from this one, or from an earlier version of it. A copy of a
     * private note is private to whoever made the copy. Nobody is told they're
     * mentioned again.
     */
    async duplicate(session: Session | null, id: string, versionId?: string): Promise<NoteRow> {
      const s = core.allow(session, "editor");
      if (kind !== "note") throw new TeamError("invalid", "Only notes can be copied.");
      return db.transaction(async (tx) => {
        const [note] = await tx.select().from(notes).where(and(eq(notes.id, id), visible(s)));
        if (!note) throw notFound();
        const [version] = versionId === undefined ? [note] : await tx.select({ text: noteVersions.text }).from(noteVersions).innerJoin(notes, eq(notes.id, noteVersions.noteId)).where(and(past(s, id), eq(noteVersions.id, versionId)));
        if (!version) throw new TeamError("not_found", "That version doesn't exist.");
        return make(tx, s, { title: `${note.title.slice(0, LIMITS.title - 7)} (copy)`, text: version.text, isPrivate: note.isPrivate }, true);
      });
    },

    /** Puts an earlier version back as a new edit. What it replaces is kept as a version too. */
    async restore(session: Session | null, id: string, versionId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        const [version] = await tx.select().from(noteVersions).where(and(eq(noteVersions.id, versionId), eq(noteVersions.noteId, id)));
        if (!version) throw new TeamError("not_found", "That version doesn't exist.");
        const { doc, count } = await load(tx, id);
        const before = Y.encodeStateVector(doc);
        const text = doc.getText(NOTE_FIELD);
        doc.transact(() => {
          text.delete(0, text.length);
          text.insert(0, version.text);
        });
        await append(tx, s, note, doc, count, Y.encodeStateAsUpdate(doc, before), { keep: true });
      });
    },
  };
}
