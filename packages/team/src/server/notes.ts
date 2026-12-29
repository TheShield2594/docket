/**
 * Notes and canvases, which several people can work in at once. Each is a Yjs
 * document: every edit is a small update that merges in any order, so nobody's
 * work is lost and edits made offline join in later. What it says as plain text
 * is kept beside it. A note is one text; a canvas is a map of items (`canvas.ts`).
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { and, asc, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, or, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import * as Y from "yjs";
import { CANVAS_LIMITS, canvasText, itemsOf, readItems } from "../canvas";
import { diffText } from "../diff";
import { isImage, LIMITS, NOTE_DEPTH, type EntityRef, type LiveTopic } from "../model";
import { findAnchor, readAnchor } from "../note-anchor";
import { readCover, readIcon } from "../note-look";
import { excerptAroundMention, outsideText } from "../text/index";
import type { CommentMore, Comments } from "./comments";
import { like, required, TeamError, type Core, type Pointer, type Tx } from "./core";
import { canvasImages, comments as commentsTable, companies, contacts, databases, events, fileLeftovers, files, links, mailThreads, messages, notes, noteUpdates, noteVersions, rowBodies, tableRows, tasks, type NoteRow } from "./db/schema";
import type { Trashed } from "./trash";

/** Another thing that mentions or links to a note, with a short quote when its text has the mention. */
export type NoteBacklink = EntityRef & { excerpt?: string };

/** The Yjs text both ends edit. */
export const NOTE_FIELD = "body";
const COMPACT_AFTER = 100;
const VERSION_EVERY_MS = 10 * 60_000;
/** How many a list shows. */
const LISTED = 500;

export const createNotes = (core: Core, comments: Comments) => createDocuments(core, comments, "note");
export const createCanvases = (core: Core, comments: Comments) => createDocuments(core, comments, "canvas");

/** Deletes pictures from canvases for good, leaving what's in storage on the list of what's still to be removed there. */
export async function leaveImages(tx: Tx, which: SQL | undefined): Promise<void> {
  const gone = await tx.delete(canvasImages).where(which).returning({ storageKey: canvasImages.storageKey, size: canvasImages.size, workspaceId: sql<string>`(SELECT ${notes.workspaceId} FROM ${notes} WHERE ${notes.id} = ${canvasImages.canvasId})` });
  for (let i = 0; i < gone.length; i += 500) await tx.insert(fileLeftovers).values(gone.slice(i, i + 500));
}

/** A note as lists show it, without what it says. */
export interface NoteLine {
  id: string;
  title: string;
  isPrivate: boolean;
  icon?: string | null;
}

function createDocuments(core: Core, comments: Comments, kind: "note" | "canvas") {
  const { db } = core;
  const topic: LiveTopic = kind === "note" ? "notes" : "canvas";
  const textIn = (doc: Y.Doc) => (kind === "note" ? doc.getText(NOTE_FIELD).toString() : canvasText(readItems(doc)));
  const notFound = () => new TeamError("not_found", `That ${kind} doesn't exist, or it's private.`);
  const visible = (s: Session) => and(eq(notes.workspaceId, s.workspaceId), eq(notes.type, kind), isNull(notes.deletedAt), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id), core.sharedWith(s, kind, notes.id)));
  /** A private one that's been shared can be read, but is still only its owner's to change. */
  const canChange = (s: Session, n: NoteRow) => !n.isPrivate || n.createdBy === s.user.id;
  /** Its maker can delete it, and admins what everyone can see. */
  const canRemove = (s: Session, n: Pick<NoteRow, "createdBy" | "isPrivate">) => n.createdBy === s.user.id || (!n.isPrivate && core.isAdmin(s));
  const ref = (n: Pick<NoteRow, "id" | "title" | "isPrivate" | "isTemplate" | "icon">): EntityRef => ({ kind, id: n.id, title: n.title, detail: [n.isTemplate && "Template", n.isPrivate && "Private"].filter(Boolean).join(", ") || undefined, isPrivate: n.isPrivate, icon: n.icon ?? undefined, href: `/${topic}/${n.id}` });
  const audience = async (tx: Tx, n: Pick<NoteRow, "id" | "isPrivate" | "createdBy">) => (n.isPrivate ? [n.createdBy, ...(await core.shareAudience(tx, kind, n.id))] : undefined);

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

  /** Moving, deleting and hiding notes happen one at a time, so what's inside what can't change underneath. */
  const oneAtATime = (tx: Tx, s: Session) => tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`notes:${s.workspaceId}`}))`);
  type Within = Pick<NoteRow, "id" | "isPrivate" | "createdBy" | "deletedAt">;
  /** Everything inside a note, at any depth, templates too, as this person sees it. With `every`, also what they can't see or is in the trash, and what's inside that: only for finding their own. */
  async function inside(tx: Tx, s: Session, id: string, o: { lock?: boolean; every?: boolean } = {}): Promise<Within[]> {
    const all: Within[] = [];
    for (let level = [id]; level.length; ) {
      const query = tx
        .select({ id: notes.id, isPrivate: notes.isPrivate, createdBy: notes.createdBy, deletedAt: notes.deletedAt })
        .from(notes)
        .where(and(o.every ? eq(notes.workspaceId, s.workspaceId) : visible(s), inArray(notes.parentId, level)))
        .orderBy(asc(notes.id));
      const rows = await (o.lock ? query.for("update") : query);
      all.push(...rows);
      level = rows.map((r) => r.id);
    }
    return all;
  }
  /** Which of those are hidden when the note they're in is. */
  const hideWith = (s: Session, some: Within[]) => some.filter((n) => !n.isPrivate && n.createdBy === s.user.id);
  /** The notes one is inside, the outermost first, as far up as this person can see. */
  async function above(s: Session, parentId: string | null): Promise<NoteLine[]> {
    const path: NoteLine[] = [];
    for (let id = parentId; id; ) {
      const [p] = await db.select({ id: notes.id, title: notes.title, icon: notes.icon, isPrivate: notes.isPrivate, parentId: notes.parentId }).from(notes).where(and(eq(notes.id, id), visible(s)));
      if (p) path.unshift({ id: p.id, title: p.title, icon: p.icon, isPrivate: p.isPrivate });
      id = p?.parentId ?? null;
    }
    return path;
  }
  /** Checks that something `height` notes high fits inside a note, and that it isn't inside itself. Looks at every note, seen or not. */
  async function fits(tx: Tx, parentId: string, height: number, id?: string): Promise<void> {
    let depth = 0;
    for (let at: string | null = parentId; at; depth++) {
      if (at === id) throw new TeamError("invalid", "A note can't go inside itself, or inside a note that's in it.");
      const [p]: { parentId: string | null }[] = await tx.select({ parentId: notes.parentId }).from(notes).where(eq(notes.id, at));
      at = p?.parentId ?? null;
    }
    if (depth + height > NOTE_DEPTH) throw new TeamError("invalid", `Notes can be ${NOTE_DEPTH} deep at most.`);
  }
  async function heightOf(tx: Tx, id: string): Promise<number> {
    let height = 0;
    for (let level = [id]; level.length; height++) level = (await tx.select({ id: notes.id }).from(notes).where(inArray(notes.parentId, level))).map((r) => r.id);
    return height;
  }
  /** The note something is about to go inside, locked. */
  async function lockParent(tx: Tx, s: Session, id: string): Promise<NoteRow> {
    const parent = await lock(tx, s, id);
    if (parent.isTemplate) throw new TeamError("invalid", "Notes can't be kept inside a template.");
    return parent;
  }

  /** Deletes for good. */
  async function destroy(tx: Tx, ids: string[]): Promise<void> {
    if (!ids.length) return;
    await comments.removeEvery(tx, kind, ids);
    await core.forget(tx, kind, ids);
    // What's in storage is removed by the worker, along with that of deleted files.
    if (kind === "canvas") await leaveImages(tx, inArray(canvasImages.canvasId, ids));
    await tx.delete(notes).where(inArray(notes.id, ids));
  }
  /** What's in the trash that this person may put back. */
  const binned = (s: Session) => and(eq(notes.workspaceId, s.workspaceId), eq(notes.type, kind), isNotNull(notes.deletedAt), or(eq(notes.createdBy, s.user.id), core.isAdmin(s) ? eq(notes.isPrivate, false) : undefined));
  /** One of those, with what went to the trash along with it. Locked. */
  async function fromTrash(tx: Tx, s: Session, id: string): Promise<{ note: NoteRow; along: NoteRow[] }> {
    const [note] = await tx.select().from(notes).where(and(eq(notes.id, id), binned(s))).for("update");
    if (!note) throw new TeamError("not_found", `That ${kind} isn't in the trash any more.`);
    return { note, along: await tx.select().from(notes).where(and(eq(notes.deletedWith, id), isNotNull(notes.deletedAt))).orderBy(asc(notes.id)).for("update") };
  }

  async function load(tx: Tx, id: string): Promise<{ doc: Y.Doc; count: number }> {
    const rows = await tx.select().from(noteUpdates).where(eq(noteUpdates.noteId, id)).orderBy(asc(noteUpdates.seq));
    const doc = new Y.Doc();
    for (const r of rows) Y.applyUpdate(doc, r.data);
    return { doc, count: rows.length };
  }

  /** Changes a note's text from here, keeping what it was as a version. */
  async function rewrite(session: Session | null, id: string, run: (body: Y.Text) => void): Promise<void> {
    const s = core.allow(session, "editor");
    if (kind !== "note") throw new TeamError("invalid", "Only a note has text to change.");
    await db.transaction(async (tx) => {
      const note = await lock(tx, s, id);
      const { doc, count } = await load(tx, id);
      const before = Y.encodeStateVector(doc);
      doc.transact(() => run(doc.getText(NOTE_FIELD)));
      await append(tx, s, note, doc, count, Y.encodeStateAsUpdate(doc, before), { keep: true });
    });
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
    if (kind === "canvas") {
      const shown = readItems(doc).flatMap((i) => (i.type === "image" ? [i.ref] : []));
      const on = shown.length ? inArray(canvasImages.id, shown) : sql`false`;
      await tx.update(canvasImages).set({ unusedSince: sql`CASE WHEN ${on} THEN NULL ELSE ${now.toISOString()}::timestamptz END` }).where(and(eq(canvasImages.canvasId, note.id), sql`(${on}) = (${canvasImages.unusedSince} IS NOT NULL)`));
    }
    if (text !== note.text) await core.recordText(tx, s, { kind, id: note.id }, text, undefined, o.quiet);
    await core.emit(tx, s, topic, note.id, await audience(tx, note));
    return seq;
  }

  async function make(tx: Tx, s: Session, input: { title: string; text?: string | undefined; isPrivate?: boolean | undefined; parentId?: string | null | undefined; icon?: string | null; cover?: string | null }, quiet = false): Promise<NoteRow> {
    const now = new Date();
    const [row] = await tx.insert(notes).values({ id: newId(kind === "note" ? "nte" : "cnv"), type: kind, workspaceId: s.workspaceId, title: required(input.title, "The title", LIMITS.title), isPrivate: input.isPrivate ?? false, parentId: input.parentId ?? null, icon: input.icon ?? null, cover: input.cover ?? null, createdBy: s.user.id, updatedBy: s.user.id, createdAt: now, updatedAt: now }).returning();
    if (input.text && kind === "note") {
      const doc = new Y.Doc();
      doc.getText(NOTE_FIELD).insert(0, input.text);
      await append(tx, s, row!, doc, 0, Y.encodeStateAsUpdate(doc), { quiet });
    } else await core.emit(tx, s, topic, row!.id, await audience(tx, row!));
    return row!;
  }

  /** What a private note used to say wasn't what its owner shared. */
  const past = (s: Session, id: string) => and(eq(notes.id, id), visible(s), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id)));

  /** What a long text says around where it mentions this, which is more than `excerptAroundMention` needs. */
  const NEAR = 1000;
  const nearMention = (text: AnyPgColumn, id: string) => {
    const mention = sql`substring(${text} from ${`@\\[[^]\\n]{1,200}\\]\\(${kind}:${id}\\)`}::text)`;
    return sql<string | null>`substring(${text} from greatest(position(${mention} in ${text}) - ${NEAR}, 1)::int for ${2 * NEAR + 300}::int)`;
  };

  /** Things pointing at this document that this person may see, with context around the mention. */
  async function backlinksFor(s: Session, id: string): Promise<NoteBacklink[]> {
    const LIMIT = 200;
    const BATCH = 200;
    const BATCHES = 20;
    const out: NoteBacklink[] = [];
    const byHref = new Map<string, number>();
    const seen = new Set<string>();

    async function resolveLinks(unique: { key: string; kind: string; id: string }[]): Promise<{ ref: EntityRef; excerpt: string }[]> {
      const texts = new Map<string, string>();
      const commentParents = new Map<string, Pointer>();
      const commentIds = unique.filter((u) => u.kind === "comment").map((u) => u.id);
      if (commentIds.length) {
        const found = await db
          .select({ id: commentsTable.id, body: commentsTable.body, kind: commentsTable.kind, entityId: commentsTable.entityId })
          .from(commentsTable)
          .where(and(eq(commentsTable.workspaceId, s.workspaceId), inArray(commentsTable.id, commentIds)));
        for (const c of found) {
          texts.set(`comment:${c.id}`, c.body);
          commentParents.set(`comment:${c.id}`, { kind: c.kind, id: c.entityId });
        }
      }

      const pointers: Pointer[] = [];
      const lookupOf = new Map<string, string>();
      for (const u of unique) {
        const pointer = u.kind === "comment" ? commentParents.get(u.key) : { kind: u.kind, id: u.id };
        if (!pointer) continue;
        lookupOf.set(u.key, `${pointer.kind}:${pointer.id}`);
        pointers.push(pointer);
      }
      if (!pointers.length) return [];
      const resolved = await core.resolve(s, pointers);
      // What it says is only read once it's known they may see it.
      const theirs = unique.filter((u) => resolved.has(lookupOf.get(u.key) ?? ""));

      const idsOf = (fromKind: string) => theirs.filter((u) => u.kind === fromKind).map((u) => u.id);
      const load = async <T extends { id: string }>(fromKind: string, run: (ids: string[]) => Promise<T[]>, textOf: (row: T) => string) => {
        const ids = idsOf(fromKind);
        if (!ids.length) return;
        for (const row of await run(ids)) texts.set(`${fromKind}:${row.id}`, textOf(row));
      };
      await Promise.all([
        load("note", (ids) => db.select({ id: notes.id, title: notes.title, text: notes.text }).from(notes).where(and(eq(notes.workspaceId, s.workspaceId), eq(notes.type, "note"), inArray(notes.id, ids))), (r) => `${r.title}\n${r.text}`),
        load("canvas", (ids) => db.select({ id: notes.id, title: notes.title, text: notes.text }).from(notes).where(and(eq(notes.workspaceId, s.workspaceId), eq(notes.type, "canvas"), inArray(notes.id, ids))), (r) => `${r.title}\n${r.text}`),
        load("task", (ids) => db.select({ id: tasks.id, title: tasks.title, body: tasks.body }).from(tasks).where(and(eq(tasks.workspaceId, s.workspaceId), inArray(tasks.id, ids))), (r) => `${r.title}\n${r.body}`),
        load("message", (ids) => db.select({ id: messages.id, body: messages.body }).from(messages).where(and(eq(messages.workspaceId, s.workspaceId), inArray(messages.id, ids))), (r) => r.body),
        load("contact", (ids) => db.select({ id: contacts.id, about: contacts.about }).from(contacts).where(and(eq(contacts.workspaceId, s.workspaceId), inArray(contacts.id, ids))), (r) => r.about),
        load("company", (ids) => db.select({ id: companies.id, about: companies.about }).from(companies).where(and(eq(companies.workspaceId, s.workspaceId), inArray(companies.id, ids))), (r) => r.about),
        load("event", (ids) => db.select({ id: events.id, body: events.body }).from(events).where(and(eq(events.workspaceId, s.workspaceId), inArray(events.id, ids))), (r) => r.body),
        load("thread", (ids) => db.select({ id: mailThreads.id, subject: mailThreads.subject }).from(mailThreads).where(and(eq(mailThreads.workspaceId, s.workspaceId), inArray(mailThreads.id, ids))), (r) => r.subject),
        load("file", (ids) => db.select({ id: files.id, name: files.name }).from(files).where(and(eq(files.workspaceId, s.workspaceId), inArray(files.id, ids))), (r) => r.name),
        load("database", (ids) => db.select({ id: databases.id, name: databases.name }).from(databases).where(and(eq(databases.workspaceId, s.workspaceId), inArray(databases.id, ids))), (r) => r.name),
        load(
          "row",
          (ids) =>
            db
              .select({ id: tableRows.id, name: tableRows.name, search: tableRows.search, text: nearMention(rowBodies.text, id) })
              .from(tableRows)
              .innerJoin(databases, eq(databases.id, tableRows.databaseId))
              .leftJoin(rowBodies, eq(rowBodies.rowId, tableRows.id))
              .where(and(eq(databases.workspaceId, s.workspaceId), inArray(tableRows.id, ids))),
          (r) => `${r.name}\n${r.search}\n${r.text ?? ""}`,
        ),
      ]);

      const found: { ref: EntityRef; excerpt: string }[] = [];
      for (const u of unique) {
        const lookup = lookupOf.get(u.key);
        if (!lookup) continue;
        const ref = resolved.get(lookup);
        if (!ref || (ref.kind === kind && ref.id === id)) continue;
        const text = texts.get(u.key) ?? "";
        found.push({ ref, excerpt: excerptAroundMention(text, kind, id) });
      }
      return found;
    }

    for (let batch = 0; batch < BATCHES && out.length < LIMIT; batch++) {
      const rows = await db
        .select({ fromKind: links.fromKind, fromId: links.fromId })
        .from(links)
        .where(and(eq(links.workspaceId, s.workspaceId), eq(links.toKind, kind), eq(links.toId, id)))
        .orderBy(desc(links.createdAt), links.fromKind, links.fromId, links.toKind, links.toId, links.source)
        .limit(BATCH)
        .offset(batch * BATCH);
      if (!rows.length) break;
      const unique: { key: string; kind: string; id: string }[] = [];
      for (const r of rows) {
        if (r.fromKind === kind && r.fromId === id) continue;
        const key = `${r.fromKind}:${r.fromId}`;
        if (seen.has(key)) continue;
        seen.add(key);
        unique.push({ key, kind: r.fromKind, id: r.fromId });
      }
      if (unique.length) {
        for (const item of await resolveLinks(unique)) {
          const already = byHref.get(item.ref.href);
          if (already !== undefined) {
            if (!out[already]!.excerpt && item.excerpt) out[already] = { ...out[already]!, excerpt: item.excerpt };
            continue;
          }
          if (out.length >= LIMIT) continue;
          byHref.set(item.ref.href, out.length);
          out.push(item.excerpt ? { ...item.ref, excerpt: item.excerpt } : item.ref);
        }
      }
      if (rows.length < BATCH) break;
    }
    return out;
  }

  return {
    /** Every one this person can see, with all its words. */
    async everything(session: Session | null): Promise<Pick<NoteRow, "id" | "title" | "text" | "updatedAt">[]> {
      const s = core.allow(session, "viewer");
      return db.select({ id: notes.id, title: notes.title, text: notes.text, updatedAt: notes.updatedAt }).from(notes).where(visible(s)).orderBy(asc(sql`lower(${notes.title})`), asc(notes.createdAt), asc(notes.id));
    },

    /** The ones changed last, and whatever they're inside, so each has its place. `parentId` is only given for a note that's in the list. */
    async list(session: Session | null, q?: string) {
      const s = core.allow(session, "viewer");
      const find = (where: SQL | undefined) =>
        db
          .select({ id: notes.id, title: notes.title, icon: notes.icon, isPrivate: notes.isPrivate, isTemplate: notes.isTemplate, parentId: notes.parentId, createdBy: notes.createdBy, updatedAt: notes.updatedAt, updatedBy: notes.updatedBy, start: sql<string>`left(${notes.text}, 400)` })
          .from(notes)
          .where(and(visible(s), where))
          .orderBy(desc(notes.updatedAt));
      const found = await find(q?.trim() ? or(ilike(notes.title, like(q)), ilike(notes.text, like(q))) : undefined).limit(LISTED);
      const has = new Set(found.map((r) => r.id));
      if (!q?.trim())
        for (let i = 0; i < NOTE_DEPTH; i++) {
          const missing = [...new Set(found.flatMap((r) => (r.parentId && !has.has(r.parentId) ? [r.parentId] : [])))];
          const more = missing.length ? await find(inArray(notes.id, missing)) : [];
          if (!more.length) break;
          for (const r of more) has.add(r.id);
          found.push(...more);
        }
      const rows = found.map((r) => ({ ...r, parentId: r.parentId && has.has(r.parentId) ? r.parentId : null }));
      const shared = await core.sharedOnes(kind, rows.flatMap((r) => (r.isPrivate ? [r.id] : [])));
      return rows.map((r) => ({ ...r, isShared: shared.has(r.id), updatedByName: core.nameOf(s, r.updatedBy)! }));
    },

    /** Inside another note, it's as private as that one unless `isPrivate` says otherwise. From a template, it starts with what that says. */
    async create(session: Session | null, input: { title: string; /** For a note. */ text?: string | undefined; isPrivate?: boolean | undefined; parentId?: string | undefined; templateId?: string | undefined }): Promise<NoteRow> {
      const s = core.allow(session, "editor");
      if (kind !== "note" && (input.parentId || input.templateId)) throw new TeamError("invalid", "Only notes can be inside each other, or start from a template.");
      return db.transaction(async (tx) => {
        if (input.parentId) await oneAtATime(tx, s);
        const parent = input.parentId ? await lockParent(tx, s, input.parentId) : null;
        if (parent) await fits(tx, parent.id, 1);
        const [template] = input.templateId ? await tx.select({ text: notes.text, icon: notes.icon, cover: notes.cover }).from(notes).where(and(past(s, input.templateId), eq(notes.isTemplate, true))) : [];
        if (input.templateId && !template) throw new TeamError("not_found", "That template doesn't exist any more, or you can't use it.");
        return make(tx, s, { title: input.title, text: template?.text ?? input.text, isPrivate: input.isPrivate ?? parent?.isPrivate, parentId: parent?.id, icon: template?.icon ?? null, cover: template?.cover ?? null }, !!template);
      });
    },

    /** Templates this person can start a note from: everyone's, and their own private ones. */
    async templates(session: Session | null): Promise<NoteLine[]> {
      const s = core.allow(session, "viewer");
      return db.select({ id: notes.id, title: notes.title, isPrivate: notes.isPrivate }).from(notes).where(and(visible(s), eq(notes.isTemplate, true), or(eq(notes.isPrivate, false), eq(notes.createdBy, s.user.id)))).orderBy(asc(sql`lower(${notes.title})`));
    },

    async setTemplate(session: Session | null, id: string, isTemplate: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      if (kind !== "note") throw new TeamError("invalid", "Only notes can be templates.");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        await tx.update(notes).set({ isTemplate }).where(eq(notes.id, id));
        await core.emit(tx, s, topic, id, await audience(tx, note));
      });
    },

    /** Notes this one could go inside, by where they are. Leaves out itself and what's in it. */
    async places(session: Session | null, id: string): Promise<{ id: string; label: string }[]> {
      const s = core.allow(session, "viewer");
      const all = await db.select({ id: notes.id, title: notes.title, parentId: notes.parentId, isTemplate: notes.isTemplate, isPrivate: notes.isPrivate, createdBy: notes.createdBy }).from(notes).where(visible(s));
      const by = new Map(all.map((n) => [n.id, n]));
      const path = (n: (typeof all)[number]): (typeof all)[number][] => {
        const parent = n.parentId ? by.get(n.parentId) : undefined;
        return parent ? [...path(parent), n] : [n];
      };
      const mine = by.get(id)?.createdBy === s.user.id;
      return all
        .map((n) => ({ n, path: path(n) }))
        .filter(({ n, path }) => !n.isTemplate && (!n.isPrivate || (mine && n.createdBy === s.user.id)) && path.length < NOTE_DEPTH && !path.some((p) => p.id === id))
        .map(({ n, path }) => ({ id: n.id, label: path.map((p) => p.title).join(" / ") }))
        .sort((a, b) => a.label.localeCompare(b.label));
    },

    /** Puts a note, with what's in it, inside another, or at the top. */
    async move(session: Session | null, id: string, parentId: string | null): Promise<void> {
      const s = core.allow(session, "editor");
      if (kind !== "note") throw new TeamError("invalid", "Only notes can be inside each other.");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const note = await lock(tx, s, id);
        if (parentId) {
          await fits(tx, parentId, await heightOf(tx, id), id);
          const parent = await lockParent(tx, s, parentId);
          if (parent.isPrivate && note.createdBy !== s.user.id) throw new TeamError("invalid", "Someone else's note can't go inside a private one: they couldn't find it there.");
        }
        await tx.update(notes).set({ parentId }).where(eq(notes.id, id));
        await core.emit(tx, s, topic, id, await audience(tx, note));
      });
    },

    async get(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const [note] = await db.select().from(notes).where(and(eq(notes.id, id), visible(s)));
      if (!note) throw notFound();
      const [linked, history, path, children, within, every, backlinks] = await Promise.all([
        core.linked(s, { kind, id }),
        comments.history(s, { kind, id }),
        above(s, note.parentId),
        db.select({ id: notes.id, title: notes.title, icon: notes.icon, isPrivate: notes.isPrivate }).from(notes).where(and(visible(s), eq(notes.parentId, id), eq(notes.isTemplate, false))).orderBy(asc(sql`lower(${notes.title})`), asc(notes.id)),
        inside(db, s, id),
        inside(db, s, id, { every: true }),
        backlinksFor(s, id),
      ]);
      // Being inside a note that someone can't see isn't theirs to know.
      return { note: { ...note, parentId: path.at(-1)?.id ?? null }, canChange: canChange(s, note), canRemove: canChange(s, note) && canRemove(s, note), linked, history, backlinks, path, children, /** How many notes inside it, templates too, are deleted or made private with it. Ones in the trash are made private too. */ along: { removed: within.filter((n) => canRemove(s, n)).length, hidden: hideWith(s, every).length } };
    },

    /** Which discussions were about a part of the note that has since been deleted. */
    async detached(session: Session | null, id: string): Promise<string[]> {
      const s = core.allow(session, "viewer");
      const [note] = await db.select({ id: notes.id }).from(notes).where(and(eq(notes.id, id), visible(s)));
      if (!note) throw notFound();
      const about = await db.select({ id: commentsTable.id, anchor: commentsTable.anchor }).from(commentsTable).where(and(eq(commentsTable.kind, kind), eq(commentsTable.entityId, id), isNotNull(commentsTable.anchor)));
      if (!about.length) return [];
      const text = (await load(db, id)).doc.getText(NOTE_FIELD);
      return about.filter((c) => !findAnchor(text, c.anchor!)).map((c) => c.id);
    },

    /** Sets the emoji before its title, or what's across the top. Null takes it away. A picture is shown only to those who can see that file. */
    async setLook(session: Session | null, id: string, look: { icon?: string | null; cover?: string | null }): Promise<void> {
      const s = core.allow(session, "editor");
      if (kind !== "note") throw new TeamError("invalid", "Only notes have icons and covers.");
      const icon = look.icon ? readIcon(look.icon) : null;
      if (look.icon && !icon) throw new TeamError("invalid", "The icon has to be one emoji.");
      const cover = look.cover ? readCover(look.cover) : null;
      if (look.cover && !cover) throw new TeamError("invalid", "Choose one of the covers shown, or a picture.");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        if (cover?.type === "file") {
          await core.mustSee(s, { kind: "file", id: cover.id }, tx);
          const [f] = await tx.select({ mime: files.mimeType }).from(files).where(eq(files.id, cover.id));
          if (!f || !isImage(f.mime)) throw new TeamError("invalid", "A cover has to be a PNG, JPEG, GIF or WebP picture.");
        }
        await tx.update(notes).set({ ...(look.icon !== undefined ? { icon } : {}), ...(look.cover !== undefined ? { cover: look.cover } : {}), updatedAt: new Date(), updatedBy: s.user.id }).where(eq(notes.id, id));
        await core.emit(tx, s, topic, id, await audience(tx, note));
        await core.tellFavourites(tx, s, kind, [id]);
      });
    },

    /** Whoever can read it can say something about it, or about a part of it. */
    async comment(session: Session | null, id: string, body: string, more: Pick<CommentMore, "parentId"> & { anchor?: unknown } = {}) {
      const s = core.allow(session, "viewer");
      const [note] = await db.select().from(notes).where(and(eq(notes.id, id), visible(s)));
      if (!note) throw notFound();
      const about = { kind, id };
      const anchor = more.anchor === undefined ? undefined : readAnchor(more.anchor);
      if (anchor === null) throw new TeamError("invalid", "Couldn't tell what the comment is about. Select it again.");
      return comments.add(s, about, body, [note.createdBy, ...(await comments.authors(about))], topic, await audience(db, note), { parentId: more.parentId, anchor });
    },

    async rename(session: Session | null, id: string, title: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const note = await lock(tx, s, id);
        await tx.update(notes).set({ title: required(title, "The title", LIMITS.title), updatedAt: new Date(), updatedBy: s.user.id }).where(eq(notes.id, id));
        await core.emit(tx, s, topic, id, await audience(tx, note));
        await core.tellFavourites(tx, s, kind, [id]);
      });
    },

    /**
     * Only the person who started a note can make it private or share it again.
     * Making it private takes their notes inside it along, ones in the trash too. Opening it doesn't: each of those is opened by itself.
     */
    async setPrivate(session: Session | null, id: string, isPrivate: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const note = await lock(tx, s, id);
        if (note.createdBy !== s.user.id) throw new TeamError("invalid", `Only the person who started a ${kind} can change who sees it.`);
        const ids = [id, ...(isPrivate ? hideWith(s, await inside(tx, s, id, { lock: true, every: true })).map((n) => n.id) : [])];
        await tx.update(notes).set({ isPrivate }).where(inArray(notes.id, ids));
        // Files added in it go too, unless someone has since put them in a place of their own.
        if (isPrivate && (await tx.update(files).set({ ownerId: s.user.id, noteId: null }).where(inArray(files.noteId, ids)).returning({ id: files.id })).length) await core.emit(tx, s, "files");
        // Everyone can see it now, or nobody else can: either way it's not shared with anyone in particular.
        await core.unshareAll(tx, kind, ids);
        for (const x of ids) await core.emit(tx, s, topic, x);
        await core.tellFavourites(tx, s, kind, ids);
      });
    },

    /** Puts it in the trash, with the notes inside it that this person may delete. Others' stay, at the top until it's back. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const note = await lock(tx, s, id);
        if (note.createdBy !== s.user.id) core.allow(s, "admin");
        const along = (await inside(tx, s, id, { lock: true })).filter((n) => canRemove(s, n));
        const gone = { deletedAt: new Date(), deletedBy: s.user.id };
        await tx.update(notes).set({ ...gone, deletedWith: null }).where(eq(notes.id, id));
        if (along.length) await tx.update(notes).set({ ...gone, deletedWith: id }).where(inArray(notes.id, along.map((n) => n.id)));
        await core.hush(tx, s, kind, [id, ...along.map((n) => n.id)]);
        await core.tellFavourites(tx, s, kind, [id, ...along.map((n) => n.id)]);
        for (const n of [note, ...along]) await core.emit(tx, s, topic, n.id, await audience(tx, n));
      });
    },

    /** What's in the trash that this person may put back. Things that went together are one, unless they may only put back some. */
    async trashed(session: Session | null): Promise<Trashed[]> {
      const s = core.allow(session, "editor");
      const rows = await db.select({ id: notes.id, title: notes.title, isPrivate: notes.isPrivate, deletedAt: notes.deletedAt, deletedBy: notes.deletedBy, deletedWith: notes.deletedWith }).from(notes).where(binned(s)).orderBy(desc(notes.deletedAt)).limit(1000);
      const has = new Set(rows.map((r) => r.id));
      return rows.filter((r) => !r.deletedWith || !has.has(r.deletedWith)).map((r) => ({ kind, id: r.id, title: r.title, isPrivate: r.isPrivate, deletedAt: r.deletedAt!, deletedByName: core.nameOf(s, r.deletedBy), along: rows.filter((x) => x.deletedWith === r.id).length }));
    },

    /** Takes it out of the trash, with what went there along with it. */
    async putBack(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const { note, along } = await fromTrash(tx, s, id);
        const all = [note, ...along];
        await tx.update(notes).set({ deletedAt: null, deletedBy: null, deletedWith: null }).where(inArray(notes.id, all.map((n) => n.id)));
        for (const n of all) await core.emit(tx, s, topic, n.id, await audience(tx, n));
        await core.tellFavourites(tx, s, kind, all.map((n) => n.id));
      });
    },

    /** Deletes something in the trash for good. What went there with it but isn't this person's to delete stays, by itself. */
    async erase(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await oneAtATime(tx, s);
        const { note, along } = await fromTrash(tx, s, id);
        await tx.update(notes).set({ deletedWith: null }).where(eq(notes.deletedWith, id));
        await destroy(tx, [note, ...along.filter((n) => canRemove(s, n))].map((n) => n.id));
      });
    },

    /** Deletes for good what went to the trash before this. */
    async sweep(before: Date): Promise<void> {
      await db.transaction(async (tx) => destroy(tx, (await tx.select({ id: notes.id }).from(notes).where(and(eq(notes.type, kind), lt(notes.deletedAt, before))).orderBy(asc(notes.id)).limit(500).for("update", { skipLocked: true })).map((r) => r.id)));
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

    /** Adds to the end of a note, as a new edit. */
    async addText(session: Session | null, id: string, text: string): Promise<void> {
      await rewrite(session, id, (body) => {
        const now = body.toString();
        body.insert(body.length, `${!now.trim() ? "" : now.endsWith("\n\n") ? "" : now.endsWith("\n") ? "\n" : "\n\n"}${text.trim()}\n`);
      });
    },

    /** Replaces one passage of a note. Only if it's still there, word for word, and just once. */
    async replaceText(session: Session | null, id: string, was: string, text: string): Promise<void> {
      await rewrite(session, id, (body) => {
        const now = body.toString();
        const at = was ? now.indexOf(was) : -1;
        if (at < 0 || now.indexOf(was, at + 1) >= 0) throw new TeamError("conflict", "That part of the note has changed since this was drafted. Reject this and ask again.");
        // Only what differs, so comments on the rest, and whoever's writing in it, stay where they are.
        let i = at;
        for (const p of diffText(was, text)) {
          if (p.type === "removed") body.delete(i, p.text.length);
          else {
            if (p.type === "added") body.insert(i, p.text);
            i += p.text.length;
          }
        }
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
        // Beside the original, if that's somewhere this person can put things.
        const [parent] = note.parentId ? await tx.select().from(notes).where(and(eq(notes.id, note.parentId), visible(s))).for("update") : [];
        const beside = parent && canChange(s, parent) && !parent.isTemplate ? parent : undefined;
        return make(tx, s, { title: `${note.title.slice(0, LIMITS.title - 7)} (copy)`, text: version.text, isPrivate: note.isPrivate, parentId: beside?.id, icon: note.icon, cover: note.cover }, true);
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
          // Only what differs, so that what stays is still the same text to whoever is writing in it or has commented on it.
          let at = 0;
          for (const p of diffText(text.toString(), version.text)) {
            if (p.type === "removed") text.delete(at, p.text.length);
            else {
              if (p.type === "added") text.insert(at, p.text);
              at += p.text.length;
            }
          }
        });
        await append(tx, s, note, doc, count, Y.encodeStateAsUpdate(doc, before), { keep: true });
      });
    },
  };
}
