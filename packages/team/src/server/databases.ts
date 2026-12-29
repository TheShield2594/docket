/**
 * Databases: tables a team makes for itself. Everyone in the workspace sees
 * them, and editors change them, fields included. A private one is only for
 * whoever made it, and can be shared to read, like a note. A link in a cell,
 * and a row of another database, shows only to people who may see it.
 *
 * Changing a field's type rewrites every value. Whatever the new type can't say
 * exactly is kept in a text field beside it, so nothing is lost.
 */
import { createHash } from "node:crypto";
import type { Session } from "@platform/auth";
import { csvText, newId, parseCsv, toCsv } from "@platform/core";
import { and, asc, count, desc, eq, gt, ilike, inArray, isNotNull, isNull, lt, max, notInArray, or, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import * as Y from "yjs";
import { kindLabel, LIMITS, type EntityRef } from "../model";
import { canGroup, cleanView, daysIn, display, each, grouped, pageOfGroups, sayDuration, totalKind, FIELD_TYPES, fromText, hasOptions, inList, isComputed, isDated, isDay, isFixed, isFormat, isGroup, isNumeric, isPointing, kindOf, matches, NAME, PLAIN_VIEW, pointer, sameNumber, sameValue, sorted, TABLE_LIMITS, toText, upgradeView, type CellValue, type FieldType, type FilterNode, type Reader, type RowData, type RowFacts, type RowTemplate, type SavedConfig, type TableField, type Total, type ViewConfig, type Words } from "../table";
import { findMentions, mentionToken, outsideText, plainText } from "../text/index";
import { addUp, FormulaError, prepare, toIds, toNames } from "../formula";
import { DAY } from "../time";
import type { Comments } from "./comments";
import { like, optional, required, TeamError, type Core, type Pointer, type Tx } from "./core";
import { databases, rowBodies, rowLinks, rowUpdates, tableRows, tableViews, type DatabaseRow, type TableRow, type TableViewRow } from "./db/schema";
import type { Trashed } from "./trash";

export interface DatabaseItem extends DatabaseRow {
  count: number;
  /** A private one that's shared with people in a conversation. */
  isShared: boolean;
}
export interface RowView {
  id: string;
  name: string;
  data: RowData;
  /** Whether something is written in it, as a page of its own. */
  written: boolean;
}
/** Some of a table's rows that go together. */
export interface RowGroup {
  key: string;
  label: string;
  /** How many there are in all, also when they're folded away or on another page. */
  count: number;
  closed: boolean;
  /** It began on an earlier page. */
  more: boolean;
  /** The ones on this page. A row can be in several groups. */
  rowIds: string[];
  totals: { field: string; how: Total; text: string }[];
}
/** The Yjs text both ends edit, which is what a note's is called too, so the same editor does for both. */
const BODY = "body";
const COMPACT_AFTER = 100;
type Row = Pick<TableRow, "id" | "name" | "data"> & Partial<RowFacts>;
/** Who's looking, for what depends on the day or the hour. */
interface Now {
  today?: string | undefined;
  /** Their time zone. */
  tz?: string | undefined;
}
/** What `several` changes in one row. The name goes by `NAME`. */
interface Edit {
  row: TableRow;
  values: [field: string, value: CellValue | null][];
}

/** What an import and pasting say a value should have been. */
const EXPECTED: Record<FieldType, string> = {
  text: "short enough",
  number: "a number",
  date: "a date like 2026-12-31",
  choice: "a choice that can be added",
  choices: "a list of choices that can be added",
  person: "one person here",
  checkbox: "yes or no",
  url: "a web address",
  email: "an email address",
  phone: "a phone number",
  rating: "a number from 1 to 5",
  duration: "a length of time like 1h 30m",
  link: "a link from here",
  files: "a list of files from here",
  rows: "a list of rows from there",
  lookup: "",
  total: "",
  formula: "",
  serial: "",
  created: "",
  creator: "",
  edited: "",
  editor: "",
};

/** Things everyone in the workspace can see unless they're private, so their names can go in shared text. */
const OPEN_KINDS = ["task", "contact", "company", "event", "database", "row"];

export function createDatabases(core: Core, comments: Comments) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That database doesn't exist, or it's private.");
  const noRow = () => new TeamError("not_found", "That row doesn't exist, or it was deleted.");
  /** Ones this person may see, wherever they are. */
  const seen = (s: Session) => or(eq(databases.isPrivate, false), eq(databases.createdBy, s.user.id), core.sharedWith(s, "database", databases.id));
  /** Ones they may change, if they may change anything. A private one that's been shared is still only its owner's to change. */
  const changeable = (s: Session) => or(eq(databases.isPrivate, false), eq(databases.createdBy, s.user.id));
  const canChange = (s: Session, d: Pick<DatabaseRow, "isPrivate" | "createdBy">) => !d.isPrivate || d.createdBy === s.user.id;
  const onlyTheirs = (s: Session, d: Pick<DatabaseRow, "createdBy">) => new TeamError("invalid", `This database was shared with you to read. Only ${core.nameOf(s, d.createdBy)} can change it.`);
  /** Databases this person can see that aren't in the trash. */
  const ours = (s: Session) => and(eq(databases.workspaceId, s.workspaceId), isNull(databases.deletedAt), seen(s));
  /** The same for rows, joined with their databases. */
  const ourRows = (s: Session) => and(ours(s), isNull(tableRows.deletedAt));
  const mine = (s: Session, id: string) => and(eq(databases.id, id), ours(s));
  const liveRow = (id: string, rowId: string) => and(eq(tableRows.id, rowId), eq(tableRows.databaseId, id), isNull(tableRows.deletedAt));
  const titled = (name: string) => name || "Untitled";
  const databaseRef = (d: Pick<DatabaseRow, "id" | "name" | "isPrivate">): EntityRef => ({ kind: "database", id: d.id, title: d.name, detail: d.isPrivate ? "Private" : undefined, isPrivate: d.isPrivate, href: `/databases/${d.id}` });
  const rowRef = (r: { id: string; name: string; databaseId: string; database: string; isPrivate: boolean }): EntityRef => ({ kind: "row", id: r.id, title: titled(r.name), detail: r.database, isPrivate: r.isPrivate, href: `/databases/${r.databaseId}/${r.id}` });
  const findRows = (tx: Tx) => tx.select({ id: tableRows.id, name: tableRows.name, databaseId: tableRows.databaseId, database: databases.name, isPrivate: databases.isPrivate }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId));

  core.register({
    kind: "database",
    resolve: async (tx, s, ids) => (await tx.select().from(databases).where(and(ours(s), inArray(databases.id, ids)))).map(databaseRef),
    search: async (s, q, limit) => (await db.select().from(databases).where(and(ours(s), ilike(databases.name, like(q)))).orderBy(asc(databases.name)).limit(limit)).map(databaseRef),
    async owner(tx, s, id) {
      const [d] = await tx.select().from(databases).where(mine(s, id));
      return d?.isPrivate ? d.createdBy : null;
    },
  });
  // Views can be favourites. They aren't searched for, so nothing offers to mention one.
  core.register({
    kind: "view",
    resolve: async (tx, s, ids) => (await tx.select({ v: tableViews, database: databases.name, isPrivate: databases.isPrivate }).from(tableViews).innerJoin(databases, eq(databases.id, tableViews.databaseId)).where(and(ours(s), inArray(tableViews.id, ids)))).map(({ v, database, isPrivate }) => ({ kind: "view", id: v.id, title: v.name, detail: database, isPrivate, href: `/databases/${v.databaseId}?view=${v.id}` })),
  });
  core.register({
    kind: "row",
    resolve: async (tx, s, ids) => (await findRows(tx).where(and(ourRows(s), inArray(tableRows.id, ids)))).map(rowRef),
    // Each index by itself: one condition with "or" across two tables could use neither.
    search: async (s, q, limit) => (await findRows(db).where(and(ourRows(s), inArray(tableRows.id, db.select({ id: tableRows.id }).from(tableRows).where(ilike(tableRows.search, like(q))).union(db.select({ id: rowBodies.rowId }).from(rowBodies).where(ilike(rowBodies.text, like(q))))))).orderBy(desc(tableRows.updatedAt)).limit(limit)).map(rowRef),
    async partOf(tx, s, id) {
      const [r] = await findRows(tx).where(and(ourRows(s), eq(tableRows.id, id)));
      return r ? { kind: "database", id: r.databaseId } : null;
    },
    async read(tx, s, id) {
      const [r] = await tx.select({ row: tableRows, d: databases }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), eq(tableRows.id, id)));
      if (!r) return null;
      // Nothing from other databases that are private: whoever is asking may have said this row is fine to read, not those.
      const d = await ready(tx, s, r.d, true);
      const [row] = await d.fill(tx, s, [r.row]);
      // Not what it links to by name: that may be more private than the row is.
      const words = { person: (x: string) => core.nameOf(s, x) ?? "", link: (x: string) => `link to ${kindLabel(pointer(x).kind)}` };
      const linked = await core.resolve(s, r.d.fields.flatMap((f) => (f.type === "rows" ? each(row!.data[f.id]).map(pointer) : [])), tx);
      const titles = (v: CellValue | undefined) => each(v).map((p) => linked.get(p)?.title ?? "").join(", ");
      const written = outsideText(await bodyText(tx, id)).trim();
      return { text: [`${titled(r.row.name)}, a row in ${r.d.name}`, ...d.fields.flatMap((f) => (row!.data[f.id] === undefined ? [] : [`${f.name}: ${f.type === "rows" ? titles(row!.data[f.id]) : display(row!.data[f.id], f, words)}`])), ...(written ? ["", written] : [])].join("\n") };
    },
  });

  /** The database, held so its fields and rows can't change underneath. */
  async function hold(tx: Tx, s: Session, id: string): Promise<DatabaseRow> {
    const [d] = await tx.select().from(databases).where(mine(s, id)).for("update");
    if (!d) throw notFound();
    if (!canChange(s, d)) throw onlyTheirs(s, d);
    return d;
  }
  /**
   * The database, held with the ones its rows are linked to, so that none of them can be made private while
   * links to their rows are made and written down. In the order `holdBoth` does. With `only`, just the one that field is about.
   */
  async function holdLinked(tx: Tx, s: Session, id: string, only?: string): Promise<DatabaseRow> {
    const linkedTo = (fields: TableField[]) => fields.flatMap((f) => (f.relation && f.relation.database !== id && (!only || f.id === only) ? [f.relation.database] : []));
    const [was] = await tx.select({ fields: databases.fields }).from(databases).where(mine(s, id));
    if (!was) throw notFound();
    const others = new Set(linkedTo(was.fields));
    let d: DatabaseRow | undefined;
    for (const x of [id, ...others].sort()) {
      if (x === id) d = await hold(tx, s, id);
      else await tx.select({ id: databases.id }).from(databases).where(eq(databases.id, x)).for("share");
    }
    if (linkedTo(d!.fields).some((x) => !others.has(x))) throw new TeamError("invalid", "The fields of this database have just changed. Reload the page and try again.");
    return d!;
  }
  /** Tells open pages of a database's change: everyone's, or only those of the people who can see a private one. */
  async function tell(tx: Tx, s: { workspaceId: string }, id: string): Promise<void> {
    const [d] = await tx.select({ isPrivate: databases.isPrivate, createdBy: databases.createdBy }).from(databases).where(eq(databases.id, id));
    await core.emit(tx, s, "databases", id, d?.isPrivate ? [d.createdBy, ...(await core.shareAudience(tx, "database", id))] : undefined);
  }
  /** Holds two databases, always in the same order so that two people doing this don't wait for each other. */
  async function holdBoth(tx: Tx, s: Session, id: string, other: string): Promise<{ d: DatabaseRow; o: DatabaseRow }> {
    const held = new Map<string, DatabaseRow>();
    for (const x of [...new Set([id, other])].sort()) {
      // The other one may be in the trash. It keeps its fields there.
      const [d] = await tx.select().from(databases).where(and(eq(databases.id, x), eq(databases.workspaceId, s.workspaceId))).for("update");
      if (!d || (x === id && d.deletedAt)) throw notFound();
      // Whether it's there at all isn't theirs to know, unless it's been shared with them.
      if (!canChange(s, d)) throw (await tx.select({ id: databases.id }).from(databases).where(mine(s, x))).length ? onlyTheirs(s, d) : x === id ? notFound() : new TeamError("invalid", "That's about rows of someone's private database, so only they can change it.");
      held.set(x, d);
    }
    return { d: held.get(id)!, o: held.get(other)! };
  }
  /** Rows of other databases that may be shown in one. With `strict`, none of a private one's, even to those who can see it. */
  const shownIn = (s: Session, id: string, strict: boolean) => (strict ? or(eq(databases.isPrivate, false), eq(databases.id, id)) : seen(s));
  /** These rows with the rows they're linked to filled in, leaving out any in the trash or that this person can't see. */
  async function withLinks<R extends Row>(tx: Tx, s: Session, { id, fields }: Pick<DatabaseRow, "id" | "fields">, rows: R[], strict = false): Promise<R[]> {
    const pairs = fields.flatMap((f) => (f.relation ? [{ f, r: f.relation }] : []));
    if (!pairs.length || !rows.length) return rows;
    const found = new Map<string, RowData>();
    for (const side of ["a", "b"] as const) {
      const some = pairs.filter((p) => p.r.side === side);
      if (!some.length) continue;
      const [own, other] = side === "a" ? [rowLinks.a, rowLinks.b] : [rowLinks.b, rowLinks.a];
      const links = await tx
        .select({ relation: rowLinks.relation, own, other })
        .from(rowLinks)
        .innerJoin(tableRows, eq(tableRows.id, other))
        .innerJoin(databases, eq(databases.id, tableRows.databaseId))
        .where(and(inArray(rowLinks.relation, some.map((p) => p.r.id)), rows.length <= 500 ? inArray(own, rows.map((r) => r.id)) : undefined, isNull(tableRows.deletedAt), isNull(databases.deletedAt), shownIn(s, id, strict)))
        .orderBy(asc(rowLinks.number));
      const byRelation = new Map(some.map((p) => [p.r.id, p.f.id]));
      for (const l of links) {
        const data = found.get(l.own) ?? {};
        found.set(l.own, data);
        const at = byRelation.get(l.relation)!;
        ((data[at] ??= []) as string[]).push(`row:${l.other}`);
      }
    }
    return rows.map((r) => (found.has(r.id) ? { ...r, data: { ...r.data, ...found.get(r.id) } } : r));
  }
  /** A database with its fields ready to be worked out as one person sees them, and a way to fill in rows. Only for reading: what's worked out isn't stored. */
  async function ready(tx: Tx, s: Session, d: DatabaseRow, strict = false) {
    const via = d.fields.flatMap((f) => (f.relation ? [f.relation.database] : []));
    const others = via.length ? await tx.select({ id: databases.id, fields: databases.fields, isPrivate: databases.isPrivate, createdBy: databases.createdBy, shown: sql<boolean>`(${shownIn(s, d.id, strict)})` }).from(databases).where(and(inArray(databases.id, via), eq(databases.workspaceId, d.workspaceId))) : [];
    const p = prepare(d.fields, new Map(others.map((o) => [o.id, o.fields])));
    const at = (id: string | undefined) => others.find((o) => o.id === id);
    const fields = p.fields.map((f): TableField => {
      if (f.relation) {
        const o = at(f.relation.database);
        return !o || (o.shown && canChange(s, o)) ? f : { ...f, closed: o.shown ? "read" : "hidden" };
      }
      // What a field of a private database is called, and its choices, are as private as its rows.
      const from = at(d.fields.find((x) => x.id === (f.lookup ?? f.total)?.via)?.relation?.database);
      if (!from || from.shown) return f;
      return { ...f, ...(f.source ? { source: { id: f.source.id, name: "", type: f.source.type, ...(f.source.options ? { options: [] } : {}), ...(f.source.result ? { result: f.source.result } : {}) } } : {}), ...(f.broken ? { broken: "It uses a private database." } : {}) };
    });
    return {
      ...d,
      fields,
      /** These rows with their links, totals and formulas. */
      async fill<R extends Row>(tx: Tx, s: Session, rows: R[], { today = new Date().toISOString().slice(0, 10), tz }: Now = {}): Promise<R[]> {
        const linked = await withLinks(tx, s, d, rows, strict);
        if (!p.fields.some((f) => isComputed(f.type) && !f.broken)) return linked;
        const ids = [...new Set(linked.flatMap((r) => p.needs.flatMap((f) => each(r.data[f]).map((x) => pointer(x).id))))];
        const there = new Map<string, Row>();
        for (let i = 0; i < ids.length; i += 5000) for (const r of await tx.select({ id: tableRows.id, name: tableRows.name, data: tableRows.data, number: tableRows.number, createdAt: tableRows.createdAt, createdBy: tableRows.createdBy, updatedAt: tableRows.updatedAt, updatedBy: tableRows.updatedBy }).from(tableRows).where(inArray(tableRows.id, ids.slice(i, i + 5000)))) there.set(`row:${r.id}`, r);
        return linked.map((r) => p.fill(r, { today, tz, person: person(s), linked: (x) => there.get(x) }));
      },
    };
  }
  type Ready = Awaited<ReturnType<typeof ready>>;

  /** Every row, those in the trash included, so what's in them keeps fitting the fields. */
  const rowsOf = (tx: Tx, id: string) => tx.select().from(tableRows).where(eq(tableRows.databaseId, id)).orderBy(asc(tableRows.number));
  const fieldOf = (d: DatabaseRow, id: string): TableField => {
    const f = d.fields.find((x) => x.id === id);
    if (!f) throw new TeamError("not_found", "That field doesn't exist any more.");
    return f;
  };
  const person = (s: Session) => (id: string) => core.nameOf(s, id) ?? "";
  const searchText = (name: string, data: RowData, fields: TableField[]) => [name, ...fields.flatMap((f) => (data[f.id] !== undefined && ["text", "number", "date", "choice", "choices", "url", "email", "phone"].includes(f.type) ? [f.type === "number" ? String(data[f.id]) : display(data[f.id], f, { person: () => "", link: () => "" })] : []))].join("\n");

  function fieldName(fields: TableField[], name: string, not?: string): string {
    const clean = required(name.replace(/\s+/g, " "), "The field's name", 80);
    if (clean.toLowerCase() === "name" || fields.some((f) => f.id !== not && f.name.toLowerCase() === clean.toLowerCase())) throw new TeamError("conflict", `There's already a field called “${clean}”.`);
    return clean;
  }
  const room = (n: number) => {
    if (n > TABLE_LIMITS.fields) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.fields} fields at most.`);
  };

  /** Checks a value from a form, or from an open page that may be out of date. Null empties the cell. */
  async function check(tx: Tx, s: Session, f: TableField, v: CellValue | null, old: CellValue | undefined): Promise<CellValue | null> {
    if (v === null || v === "" || v === false || (Array.isArray(v) && !v.length)) return null;
    if (sameValue(v, old)) return v;
    const bad = (why: string) => new TeamError("invalid", `${f.name}: ${why}`);
    if (isComputed(f.type)) throw bad("this is worked out from the rest, so it can't be filled in.");
    // From a page opened before the field became another kind.
    if (f.type === "rows" || Array.isArray(v) !== (f.type === "choices" || f.type === "files")) throw bad("this field has changed. Reload the page and try again.");
    switch (f.type) {
      case "text":
        return optional(String(v), f.name, TABLE_LIMITS.text) || null;
      case "number": {
        const n = typeof v === "number" ? v : (fromText(String(v), "number", { people: [], option: () => undefined, format: f.format }) as number | null | undefined);
        if (n === undefined || (n !== null && !Number.isFinite(n))) throw bad("that isn't a number.");
        return n;
      }
      case "rating":
      case "duration":
      case "url":
      case "email":
      case "phone": {
        const read = typeof v === "number" ? sameNumber(v, f.type) : fromText(String(v), f.type, { people: [], option: () => undefined });
        if (read === undefined) throw bad({ rating: "choose a number from 1 to 5.", duration: "write it like 1h 30m, 1:30 or 45m.", url: "that isn't a web address.", email: "that isn't an email address.", phone: "that isn't a phone number." }[f.type]);
        return read;
      }
      case "date":
        if (!isDay(String(v))) throw bad("that isn't a real date.");
        return String(v);
      case "choice":
        if (!f.options?.some((o) => o.id === v)) throw bad("choose one from the list.");
        return v;
      case "choices": {
        const ids = [...new Set(each(v))];
        if (ids.some((id) => !f.options?.some((o) => o.id === id))) throw bad("choose from the list.");
        if (ids.length > TABLE_LIMITS.chosen) throw bad(`choose ${TABLE_LIMITS.chosen} at most.`);
        return ids;
      }
      case "files": {
        const all = [...new Set(each(v))];
        if (all.length > TABLE_LIMITS.files) throw bad(`it can hold ${TABLE_LIMITS.files} files at most.`);
        // Ones that were there already may be out of this person's sight.
        for (const x of all.filter((y) => !each(old).includes(y))) {
          if (pointer(x).kind !== "file") throw bad("that isn't a file.");
          await core.mustSee(s, pointer(x), tx);
        }
        return all;
      }
      case "person":
        return core.mustBeMember(s, String(v));
      case "checkbox":
        if (v !== true) throw bad("that isn't yes or no.");
        return true;
      case "link": {
        const p = pointer(String(v));
        if (p.kind === "user") core.mustBeMember(s, p.id);
        else await core.mustSee(s, p, tx);
        return `${p.kind}:${p.id}`;
      }
      default:
        throw bad("it can't be filled in like this.");
    }
  }

  const bodyText = async (tx: Tx, id: string): Promise<string> => (await tx.select({ text: rowBodies.text }).from(rowBodies).where(eq(rowBodies.rowId, id)))[0]?.text ?? "";
  /** Links and mentions from a whole row, and what's written in it. */
  async function record(tx: Tx, s: Session, fields: TableField[], r: Row, quiet = false): Promise<string[]> {
    const texts = fields.flatMap((f) => (f.type === "text" && r.data[f.id] !== undefined ? [String(r.data[f.id])] : []));
    const links = fields.flatMap((f) => (f.type === "link" || f.type === "files" ? each(r.data[f.id]).map((p) => mentionToken({ label: "a link", ...pointer(p) })) : []));
    return core.recordText(tx, s, { kind: "row", id: r.id }, [titled(r.name), ...texts, ...links, await bodyText(tx, r.id)].join("\n"), undefined, quiet);
  }
  const pointsAt = (v: CellValue | undefined, f: TableField) => v !== undefined && (f.type === "link" || f.type === "files" || (f.type === "text" && findMentions(String(v)).length > 0));

  /** Writes rows. With `by`, someone changed what's in them; without, only how the database keeps it changed. */
  async function save(tx: Tx, rows: Row[], fields: TableField[], by?: Session): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      const some = JSON.stringify(rows.slice(i, i + 500).map((r) => ({ id: r.id, name: r.name, data: r.data, search: searchText(r.name, r.data, fields) })));
      await tx.execute(sql`UPDATE team_rows r SET name = v.name, data = v.data, search = v.search${by ? sql`, updated_at = now(), updated_by = ${by.user.id}` : sql``} FROM jsonb_to_recordset(${some}::jsonb) AS v(id text, name text, data jsonb, search text) WHERE r.id = v.id`);
    }
  }

  /** Everything needed to show rows as one person sees them. */
  async function wordsFor(s: Session, fields: TableField[], rows: Row[]): Promise<{ words: Words; refs: Map<string, EntityRef> }> {
    const links = fields.filter(isPointing);
    const refs = await core.resolve(s, rows.flatMap((r) => links.flatMap((f) => each(r.data[f.id]).map(pointer))));
    return { refs, words: { me: s.user.id, person: person(s), link: (p) => refs.get(p)?.title } };
  }

  /** The rows a view shows, in its order. */
  async function look(s: Session, d: Ready, config: ViewConfig, now?: Now): Promise<TableRow[]> {
    const live = (await rowsOf(db, d.id)).filter((r) => !r.deletedAt);
    const rows = (await d.fill(db, s, live, now)).filter((r) => matches(r, d.fields, config, s.user.id));
    // By date where that's what places them, for when they're shown or exported as a list.
    const sorts = config.sorts.length ? config.sorts : isDated(config.layout) ? [{ field: config.dateBy!, desc: false }] : [];
    const by = d.fields.filter((f) => sorts.some((x) => x.field === f.id));
    return sorted(rows, d.fields, sorts, (await wordsFor(s, by, by.some(isPointing) ? rows : [])).words);
  }

  /** A row someone is about to write in, if they may. Its database can't be deleted or made private meanwhile, but others can write in its other rows. */
  async function holdBody(tx: Tx, s: Session, rowId: string): Promise<{ d: DatabaseRow; row: TableRow; seq: number; text: string }> {
    const [at] = await tx.select({ id: tableRows.databaseId }).from(tableRows).where(eq(tableRows.id, rowId));
    const [d] = at ? await tx.select().from(databases).where(mine(s, at.id)).for("share") : [];
    if (!d) throw noRow();
    if (!canChange(s, d)) throw onlyTheirs(s, d);
    const [row] = await tx.select().from(tableRows).where(liveRow(d.id, rowId));
    if (!row) throw noRow();
    await tx.insert(rowBodies).values({ rowId }).onConflictDoNothing();
    const [body] = await tx.select().from(rowBodies).where(eq(rowBodies.rowId, rowId)).for("update");
    return { d, row, seq: body!.seq, text: body!.text };
  }
  /** Tells pages with a row open that something was written in it, or with `data`, where someone's cursor is. */
  const tellBody = async (tx: Tx, s: Session, d: DatabaseRow, rowId: string, data?: string) => core.emit(tx, s, "rows", rowId, d.isPrivate ? [d.createdBy, ...(await core.shareAudience(tx, "database", d.id))] : undefined, data);

  /** What to make of a field in a group of rows, as words. */
  function sumUp(s: Session, f: TableField, how: Total, rows: TableRow[]): string {
    const v = addUp(how, rows.map((r) => r.data[f.id]), f, person(s));
    if (v === undefined) return "";
    const same = ["sum", "average", "min", "max"].includes(how);
    const n = how === "average" ? Math.round(Number(v) * 100) / 100 : v;
    if (same && f.type === "duration") return sayDuration(Math.round(Number(n)));
    return display(n, { type: "total", total: { via: "", how }, result: totalKind(how), ...(same ? { format: f.format } : {}) }, { person: person(s), link: () => undefined });
  }

  /** Deletes rows for good, with their discussions. */
  async function destroyRows(tx: Tx, ids: string[]): Promise<void> {
    if (!ids.length) return;
    await comments.removeEvery(tx, "row", ids);
    await core.forget(tx, "row", ids);
    await tx.delete(tableRows).where(inArray(tableRows.id, ids));
  }
  /** Holds a database and the ones it shares fields with, in the order `holdBoth` does. In the trash it can't get new ones. */
  async function lockPaired(tx: Tx, id: string): Promise<void> {
    const [d] = await tx.select({ fields: databases.fields }).from(databases).where(eq(databases.id, id));
    for (const x of [...new Set([id, ...(d?.fields.flatMap((f) => (f.relation ? [f.relation.database] : [])) ?? [])])].sort()) await tx.select({ id: databases.id }).from(databases).where(eq(databases.id, x)).for("update");
  }
  const viewIds = async (tx: Tx, id: string) => (await tx.select({ id: tableViews.id }).from(tableViews).where(eq(tableViews.databaseId, id))).map((v) => v.id);
  /** A database's name or whereabouts changed, and that of its views with it. */
  const tellKept = async (tx: Tx, s: Session, id: string) => {
    await core.tellFavourites(tx, s, "database", [id]);
    await core.tellFavourites(tx, s, "view", await viewIds(tx, id));
  };
  /** For one that's held with those it shares fields with. */
  async function destroy(tx: Tx, id: string): Promise<void> {
    await destroyRows(tx, (await tx.select({ id: tableRows.id }).from(tableRows).where(eq(tableRows.databaseId, id))).map((r) => r.id));
    // The other halves of its pairs of fields go too: there's nothing left for them to show.
    const [d] = await tx.select().from(databases).where(eq(databases.id, id));
    for (const other of [...new Set(d?.fields.flatMap((f) => (f.relation && f.relation.database !== id ? [f.relation.database] : [])))].sort()) {
      const [o] = await tx.select().from(databases).where(eq(databases.id, other)).for("update");
      if (o) await changeFields(tx, o, o, o.fields.filter((f) => f.relation?.database !== id));
    }
    await core.forget(tx, "view", await viewIds(tx, id));
    await core.forget(tx, "database", [id]);
    await tx.delete(databases).where(eq(databases.id, id));
  }
  /** Checks something is in the trash and this person's to deal with. Holds its database, and returns which that is. */
  async function fromTrash(tx: Tx, s: Session, kind: "database" | "row", id: string): Promise<string> {
    const gone = () => new TeamError("not_found", `That ${kind} isn't in the trash any more.`);
    if (kind === "database") {
      const [d] = await tx.select().from(databases).where(and(eq(databases.id, id), eq(databases.workspaceId, s.workspaceId), isNotNull(databases.deletedAt))).for("update");
      if (!d) throw gone();
      if (!canChange(s, d)) throw gone();
      if (d.createdBy !== s.user.id) core.allow(s, "admin");
      return d.id;
    }
    const row = async () => (await tx.select({ databaseId: tableRows.databaseId, createdBy: tableRows.createdBy }).from(tableRows).where(and(eq(tableRows.id, id), isNotNull(tableRows.deletedAt))))[0];
    const there = await row();
    if (!there) throw gone();
    // Every change to a row holds its database first, so this does too, and looks again once it has it.
    await hold(tx, s, there.databaseId);
    const r = await row();
    if (!r) throw gone();
    if (r.createdBy !== s.user.id) core.allow(s, "admin");
    return r.databaseId;
  }

  async function changeFields(tx: Tx, s: { workspaceId: string }, d: DatabaseRow, fields: TableField[]): Promise<void> {
    await tx.update(databases).set({ fields }).where(eq(databases.id, d.id));
    await tell(tx, s, d.id);
  }

  /** Adds rows after the last one. The database is held. */
  async function insert(tx: Tx, s: Session, d: DatabaseRow, items: { name: string; data: RowData }[], quiet = false): Promise<TableRow[]> {
    const [now] = await tx.select({ n: count(sql`CASE WHEN ${tableRows.deletedAt} IS NULL THEN 1 END`), last: max(tableRows.number) }).from(tableRows).where(eq(tableRows.databaseId, d.id));
    if (now!.n + items.length > TABLE_LIMITS.rows) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.rows.toLocaleString("en-GB")} rows at most.`);
    const [last] = await tx.update(databases).set({ lastNumber: sql`greatest(${databases.lastNumber}, ${now!.last ?? 0}) + ${items.length}` }).where(eq(databases.id, d.id)).returning({ n: databases.lastNumber });
    const from = last!.n - items.length;
    const made: TableRow[] = [];
    for (let i = 0; i < items.length; i += 500)
      made.push(
        ...(await tx
          .insert(tableRows)
          .values(items.slice(i, i + 500).map((r, j) => ({ id: newId("row"), databaseId: d.id, number: from + i + j + 1, name: r.name, data: r.data, search: searchText(r.name, r.data, d.fields), createdBy: s.user.id, updatedBy: s.user.id })))
          .returning()),
      );
    for (const r of made) if (d.fields.some((f) => pointsAt(r.data[f.id], f)) || findMentions(r.name).length) await record(tx, s, d.fields, r, quiet);
    return made;
  }

  /** Finds options by name, adding ones that are new. */
  function optionsFor(f: TableField) {
    const options = [...(f.options ?? [])];
    const byName = new Map(options.map((o) => [o.name.toLowerCase(), o.id]));
    return {
      options,
      option(name: string): string | undefined {
        const known = byName.get(name.toLowerCase());
        if (known) return known;
        if (options.length >= TABLE_LIMITS.options || name.length > TABLE_LIMITS.option) return undefined;
        const id = newId("opt");
        options.push({ id, name });
        byName.set(name.toLowerCase(), id);
        return id;
      },
    };
  }
  const people = (s: Session) => core.members(s).map((m) => m.user);
  const checkType = (t: string): FieldType => {
    if (!(FIELD_TYPES as readonly string[]).includes(t)) throw new TeamError("invalid", "Choose what kind of field it is.");
    return t as FieldType;
  };
  function newOptions(names: string[]): TableField["options"] {
    const o = optionsFor({ id: "", name: "", type: "choice" });
    for (const n of names.map((x) => x.replace(/\s+/g, " ").trim()).filter(Boolean)) if (o.option(n) === undefined) throw new TeamError("invalid", `“${n.slice(0, 40)}” can't be added. Choices can be ${TABLE_LIMITS.option} characters long, and there can be ${TABLE_LIMITS.options}.`);
    return o.options;
  }

  /** Changes one cell of a row. The database is held. */
  async function change(tx: Tx, s: Session, d: DatabaseRow, rowId: string, fieldId: string, value: CellValue | null): Promise<void> {
    const [row] = await tx.select().from(tableRows).where(liveRow(d.id, rowId));
    if (!row) throw noRow();
    await several(tx, s, d, [{ row, values: [[fieldId, fieldId === NAME ? value : await check(tx, s, fieldOf(d, fieldId), value, row.data[fieldId])]] }]);
  }
  /** Tells each person once which rows are theirs now. */
  async function tellGiven(tx: Tx, s: Session, given: Map<string, TableRow[]>): Promise<void> {
    for (const [who, rows] of given) await core.notify(tx, s, who, "assigned", { kind: "row", id: rows[0]!.id }, `${titled(rows[0]!.name)}${rows.length > 1 ? ` and ${rows.length - 1} more` : ""}`);
  }
  /** Changes cells in some rows, whose values have been checked. The database is held. Returns how many changed. */
  async function several(tx: Tx, s: Session, d: DatabaseRow, edits: Edit[]): Promise<number> {
    const changed: { row: TableRow; next: TableRow; fields: TableField[]; named: boolean }[] = [];
    for (const { row, values } of edits) {
      const next = { ...row, data: { ...row.data } };
      const fields: TableField[] = [];
      for (const [id, value] of values) {
        if (id === NAME) next.name = optional(String(value ?? ""), "The name", 200);
        else {
          if (sameValue(value ?? undefined, row.data[id])) continue;
          fields.push(fieldOf(d, id));
          if (value === null) delete next.data[id];
          else next.data[id] = value;
        }
      }
      if (fields.length || next.name !== row.name) changed.push({ row, next, fields, named: next.name !== row.name });
    }
    await save(tx, changed.map((c) => c.next), d.fields, s);
    /** Whose rows these are now, to tell each of them once. */
    const given = new Map<string, TableRow[]>();
    for (const { row, next, fields, named } of changed) {
      const about = { kind: "row", id: row.id };
      if (named) await core.log(tx, s, about, "title", { from: titled(row.name), to: titled(next.name) });
      for (const f of fields) {
        const v = next.data[f.id];
        // History is read by everyone, so a link's title stays out of it.
        const say = v === undefined ? null : f.type === "files" ? (each(v).length === 1 ? "1 file" : `${each(v).length} files`) : f.type === "link" ? "a link" : display(v, f, { person: person(s), link: () => undefined }).slice(0, 200);
        await core.log(tx, s, about, "cell", { from: f.name, to: say });
      }
      const pointed = fields.some((f) => pointsAt(row.data[f.id], f) || pointsAt(next.data[f.id], f)) || (named && findMentions(next.name + row.name).length > 0);
      const told = pointed ? await record(tx, s, d.fields, next) : [];
      for (const f of fields) {
        const who = f.type === "person" && next.data[f.id] !== undefined ? String(next.data[f.id]) : undefined;
        if (who && !told.includes(who) && !given.get(who)?.includes(next)) given.set(who, [...(given.get(who) ?? []), next]);
      }
    }
    await tellGiven(tx, s, given);
    return changed.reduce((n, c) => n + c.fields.length + Number(c.named), 0);
  }
  /** Rows that aren't in the trash, in the order asked for. */
  async function live(tx: Tx, id: string, rowIds: string[]): Promise<TableRow[]> {
    const wanted = [...new Set(rowIds)];
    const found = new Map(wanted.length ? (await tx.select().from(tableRows).where(and(eq(tableRows.databaseId, id), inArray(tableRows.id, wanted), isNull(tableRows.deletedAt)))).map((r) => [r.id, r]) : []);
    if (found.size < wanted.length) throw new TeamError("not_found", "Some of those rows were deleted. Reload the page and try again.");
    return wanted.map((x) => found.get(x)!);
  }
  const changeTemplates = (tx: Tx, id: string, templates: RowTemplate[]) => tx.update(databases).set({ templates }).where(eq(databases.id, id));

  type TotalInput = { via: string; of?: string | undefined; how: string };
  const readFormula = (text: string, fields: TableField[]): string => {
    try {
      return toIds(text, fields);
    } catch (e) {
      throw e instanceof FormulaError ? new TeamError("invalid", e.message) : e;
    }
  };
  const readLookup = (l: { via: string; of?: string | undefined } | undefined): NonNullable<TableField["lookup"]> => {
    if (!l?.via) throw new TeamError("invalid", "Choose which linked rows to show values from. If there's nothing to choose, add a field for rows of a database first.");
    if (!l.of) throw new TeamError("invalid", "Choose which of their fields to show.");
    return { via: l.via, of: l.of };
  };
  const readDescription = (text: string | undefined): Pick<TableField, "description"> => {
    const description = optional((text ?? "").trim(), "The description", TABLE_LIMITS.description);
    return description ? { description } : {};
  };
  const readFormat = (format: string | undefined): Pick<TableField, "format"> => {
    if (!format) return {};
    if (!isFormat(format)) throw new TeamError("invalid", "Choose how its numbers are shown.");
    return { format };
  };
  const readTotal = (t: TotalInput | undefined): NonNullable<TableField["total"]> => {
    if (!t?.via) throw new TeamError("invalid", "Choose which linked rows to add up. If there's nothing to choose, add a field for rows of a database first.");
    if (!t.of) return { via: t.via, how: "count" };
    return { via: t.via, of: t.of, how: t.how as NonNullable<TableField["total"]>["how"] };
  };
  /** Refuses a formula or total that couldn't be worked out, saying why. */
  async function mustWork(tx: Tx, s: Session, d: DatabaseRow, fields: TableField[], id: string): Promise<void> {
    const why = (await ready(tx, s, { ...d, fields })).fields.find((f) => f.id === id)?.broken;
    if (why) throw new TeamError("invalid", why);
  }

  function checkView(d: Pick<DatabaseRow, "fields">, saved: SavedConfig): ViewConfig {
    const config = upgradeView(saved);
    const plain = (n: FilterNode): FilterNode => (isGroup(n) ? { any: !!n.any, of: n.of.map(plain) } : { field: n.field, op: n.op, ...(n.value !== undefined ? { value: String(n.value).slice(0, 200) } : {}) });
    return cleanView({ ...config, filters: config.filters.map(plain) }, d.fields);
  }
  const inOrder = [asc(tableViews.position), asc(tableViews.createdAt), asc(tableViews.id)];

  async function one(s: Session, id: string): Promise<DatabaseRow> {
    const [d] = await db.select().from(databases).where(mine(s, id));
    if (!d) throw notFound();
    return d;
  }

  return {
    async list(session: Session | null): Promise<DatabaseItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ d: databases, n: count(tableRows.id) }).from(databases).leftJoin(tableRows, and(eq(tableRows.databaseId, databases.id), isNull(tableRows.deletedAt))).where(ours(s)).groupBy(databases.id).orderBy(asc(databases.name));
      const shared = await core.sharedOnes("database", rows.flatMap((r) => (r.d.isPrivate ? [r.d.id] : [])));
      return rows.map((r) => ({ ...r.d, count: r.n, isShared: shared.has(r.d.id) }));
    },

    /** Every database with its saved views, to choose from. */
    async choices(session: Session | null): Promise<{ id: string; name: string; views: { id: string; name: string }[] }[]> {
      const s = core.allow(session, "viewer");
      const [all, views] = await Promise.all([
        db.select({ id: databases.id, name: databases.name }).from(databases).where(ours(s)).orderBy(asc(databases.name)),
        db.select({ id: tableViews.id, name: tableViews.name, databaseId: tableViews.databaseId }).from(tableViews).innerJoin(databases, eq(databases.id, tableViews.databaseId)).where(ours(s)).orderBy(...inOrder),
      ]);
      return all.map((d) => ({ ...d, views: views.filter((v) => v.databaseId === d.id).map(({ id, name }) => ({ id, name })) }));
    },

    /**
     * A database seen through a saved view, or through `config` when someone is
     * trying out filters. `page` counts from 1; a board shows everything. A
     * calendar and a timeline show the rows with a day in `span`, or everything
     * without one, and `undated` counts those that have no day at all.
     */
    async open(session: Session | null, id: string, o: { viewId?: string | undefined; config?: SavedConfig | undefined; page?: number | undefined; span?: { from: string; to: string } | undefined } & Now = {}) {
      const s = core.allow(session, "viewer");
      const { fill, ...d } = await ready(db, s, await one(s, id));
      const views = await db.select().from(tableViews).where(eq(tableViews.databaseId, id)).orderBy(...inOrder);
      const view = views.find((v) => v.id === o.viewId) ?? null;
      const config = checkView(d, o.config ?? view?.config ?? PLAIN_VIEW);
      const all = await look(s, { ...d, fill }, config, o);
      const whole = config.layout !== "table" && config.layout !== "gallery";
      const wanted = Math.max(1, Math.floor(o.page ?? 1) || 1);
      const by = config.layout === "table" ? config.group : undefined;
      const field = by && d.fields.find((f) => f.id === by.field)!;
      const groups = by && field ? grouped(all, d.fields, by, (await wordsFor(s, [field], isPointing(field) ? all : [])).words) : null;
      const paged = groups && pageOfGroups(groups, by!.closed ?? [], wanted, TABLE_LIMITS.page);
      const pages = whole ? 1 : (paged?.pages ?? Math.max(1, Math.ceil(all.length / TABLE_LIMITS.page)));
      const page = Math.min(pages, wanted);
      const { span } = o;
      const inSpan = (r: TableRow) => {
        const days = daysIn(r, config);
        return !!days && days.from <= span!.to && days.to >= span!.from;
      };
      const shown: TableRow[] = whole ? (isDated(config.layout) && span ? all.filter(inSpan) : all) : paged ? [...new Set(paged.groups.flatMap((g) => g.rows))] : all.slice((page - 1) * TABLE_LIMITS.page, page * TABLE_LIMITS.page);
      const [{ refs }, bodies] = await Promise.all([wordsFor(s, d.fields, shown), db.select({ id: rowBodies.rowId }).from(rowBodies).innerJoin(tableRows, eq(tableRows.id, rowBodies.rowId)).where(and(eq(tableRows.databaseId, id), sql`${rowBodies.text} ~ '\\S'`))]);
      const written = new Set(bodies.map((b) => b.id));
      return { database: d, canChange: canChange(s, d), views, view, config, rows: shown.map((r): RowView => ({ id: r.id, name: r.name, data: r.data, written: written.has(r.id) })), groups: paged?.groups.map((g): RowGroup => ({ key: g.key, label: g.label, count: g.count, closed: g.closed, more: g.more, rowIds: g.rows.map((r) => r.id), totals: d.fields.flatMap((f) => (by!.totals?.[f.id] ? [{ field: f.id, how: by!.totals[f.id]!, text: sumUp(s, f, by!.totals[f.id]!, groups!.find((x) => x.key === g.key)!.rows) }] : [])) })) ?? null, refs: Object.fromEntries(refs), total: all.length, undated: isDated(config.layout) ? all.filter((r) => !daysIn(r, config)).length : 0, page, pages, linked: await core.linked(s, { kind: "database", id }) };
    },

    async create(session: Session | null, name: string, isPrivate = false): Promise<DatabaseRow> {
      const s = core.allow(session, "editor");
      const [d] = await db.insert(databases).values({ id: newId("dbs"), workspaceId: s.workspaceId, name: required(name, "The name", 80), isPrivate, createdBy: s.user.id }).returning();
      await tell(db, s, d!.id);
      return d!;
    },

    async rename(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const clean = required(name, "The name", 80);
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        await tx.update(databases).set({ name: clean }).where(eq(databases.id, id));
        await tellKept(tx, s, id);
        await tell(tx, s, id);
      });
    },

    /** Only the person who started a database can make it private or open it again. Everything in it goes with it: rows, views and what's said about them. */
    async setPrivate(session: Session | null, id: string, isPrivate: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        if (d.createdBy !== s.user.id) throw new TeamError("invalid", "Only the person who started a database can change who sees it.");
        await tx.update(databases).set({ isPrivate }).where(eq(databases.id, id));
        // Everyone can see it now, or nobody else can: either way it's not shared with anyone in particular.
        await core.unshareAll(tx, "database", [id]);
        // Pages of people who can't see it any more have to hear of it too, and so do those of databases its rows show in.
        await core.emit(tx, s, "databases", id);
        for (const x of new Set(d.fields.flatMap((f) => (f.relation && f.relation.database !== id ? [f.relation.database] : [])))) await tell(tx, s, x);
        await tellKept(tx, s, id);
      });
    },

    /** Puts a database in the trash with all its rows. Whoever made it can, and admins. */
    async remove(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        if (d.createdBy !== s.user.id) core.allow(s, "admin");
        await tx.update(databases).set({ deletedAt: new Date(), deletedBy: s.user.id }).where(eq(databases.id, id));
        await core.hush(tx, s, "row", (await rowsOf(tx, id)).map((r) => r.id));
        await core.hush(tx, s, "database", [id]);
        await tellKept(tx, s, id);
        await tell(tx, s, id);
      });
    },

    /** Databases and single rows in the trash that this person may put back. Rows of a database that's there itself come back with it. */
    async trashed(session: Session | null): Promise<Trashed[]> {
      const s = core.allow(session, "editor");
      const own = (by: PgColumn) => (core.isAdmin(s) ? undefined : eq(by, s.user.id));
      const [all, single] = await Promise.all([
        db.select().from(databases).where(and(eq(databases.workspaceId, s.workspaceId), isNotNull(databases.deletedAt), changeable(s), own(databases.createdBy))).orderBy(desc(databases.deletedAt)).limit(1000),
        db.select({ r: { id: tableRows.id, name: tableRows.name, deletedAt: tableRows.deletedAt, deletedBy: tableRows.deletedBy }, database: databases.name, isPrivate: databases.isPrivate }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ours(s), changeable(s), isNotNull(tableRows.deletedAt), own(tableRows.createdBy))).orderBy(desc(tableRows.deletedAt)).limit(1000),
      ]);
      return [
        ...all.map((d): Trashed => ({ kind: "database", id: d.id, title: d.name, isPrivate: d.isPrivate, deletedAt: d.deletedAt!, deletedByName: core.nameOf(s, d.deletedBy), along: 0 })),
        ...single.map(({ r, database, isPrivate }): Trashed => ({ kind: "row", id: r.id, title: titled(r.name), where: database, isPrivate, deletedAt: r.deletedAt!, deletedByName: core.nameOf(s, r.deletedBy), along: 0 })),
      ];
    },

    async putBack(session: Session | null, kind: "database" | "row", id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const at = await fromTrash(tx, s, kind, id);
        const back = { deletedAt: null, deletedBy: null };
        if (kind === "row") {
          const [now] = await tx.select({ n: count() }).from(tableRows).where(and(eq(tableRows.databaseId, at), isNull(tableRows.deletedAt)));
          if (now!.n >= TABLE_LIMITS.rows) throw new TeamError("invalid", `That database is full: it can have ${TABLE_LIMITS.rows.toLocaleString("en-GB")} rows at most.`);
          // The trash may have been emptied of it a moment ago.
          if (!(await tx.update(tableRows).set(back).where(and(eq(tableRows.id, id), isNotNull(tableRows.deletedAt))).returning({ id: tableRows.id })).length) throw new TeamError("not_found", "That row isn't in the trash any more.");
        } else {
          await tx.update(databases).set(back).where(eq(databases.id, id));
          await tellKept(tx, s, id);
        }
        await tell(tx, s, at);
      });
    },

    /** Deletes something in the trash for good, with its discussions. */
    async erase(session: Session | null, kind: "database" | "row", id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        if (kind === "database") await lockPaired(tx, id);
        await fromTrash(tx, s, kind, id);
        await (kind === "row" ? destroyRows(tx, [id]) : destroy(tx, id));
      });
    },

    /** Deletes for good what went to the trash before this. */
    async sweep(before: Date): Promise<void> {
      // Each on its own, so one that fails doesn't keep the others.
      for (const { id } of await db.select({ id: databases.id }).from(databases).where(lt(databases.deletedAt, before)).limit(50))
        await db.transaction(async (tx) => {
          await lockPaired(tx, id);
          // It may have been put back meanwhile.
          const [d] = await tx.select({ id: databases.id }).from(databases).where(and(eq(databases.id, id), lt(databases.deletedAt, before)));
          if (d) await destroy(tx, id);
        });
      await db.transaction(async (tx) => {
        await destroyRows(tx, (await tx.select({ id: tableRows.id }).from(tableRows).where(lt(tableRows.deletedAt, before)).limit(1000).for("update", { skipLocked: true })).map((r) => r.id));
      });
    },

    /** For each database this one's rows are linked to, its fields that can be totalled. */
    async targets(session: Session | null, id: string): Promise<Record<string, TableField[]>> {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const ids = d.fields.flatMap((f) => (f.relation ? [f.relation.database] : []));
      const all = ids.length ? await db.select().from(databases).where(and(ours(s), inArray(databases.id, ids))) : [];
      return Object.fromEntries(all.map((o) => [o.id, prepare(o.fields, null).fields.filter((f) => !f.broken && f.type !== "rows")]));
    },

    async addField(session: Session | null, id: string, input: { name: string; type: string; options?: string[] | undefined; /** For `rows`: where they are, and what the field there is called. */ database?: string | undefined; pairName?: string | undefined; formula?: string | undefined; total?: TotalInput | undefined; lookup?: { via: string; of?: string | undefined } | undefined; description?: string | undefined; format?: string | undefined }): Promise<TableField> {
      const s = core.allow(session, "editor");
      const type = checkType(input.type);
      if (type === "rows") {
        const other = input.database;
        if (!other) throw new TeamError("invalid", "Choose which database its rows are in.");
        return db.transaction(async (tx) => {
          const { d, o } = await holdBoth(tx, s, id, other);
          if (o.deletedAt) throw notFound();
          const own = d.id === o.id;
          room(d.fields.length + (own ? 2 : 1));
          room(o.fields.length + 1);
          const [rel, here, there] = [newId("rel"), newId("fld"), newId("fld")];
          const f: TableField = { id: here, name: fieldName(d.fields, input.name), type, relation: { id: rel, side: "a", database: o.id, field: there }, ...readDescription(input.description) };
          const base = own ? [...d.fields, f] : o.fields;
          let pairName = input.pairName?.trim();
          if (!pairName) {
            // Nobody chose this one, so it takes the first that's free. What a private database is called stays out of others.
            const wanted = own ? `${f.name.slice(0, 60)} (from)` : d.isPrivate ? "Linked rows" : d.name.slice(0, 70);
            const taken = new Set(["name", ...base.map((x) => x.name.toLowerCase())]);
            pairName = wanted;
            for (let n = 2; taken.has(pairName.toLowerCase()); n++) pairName = `${wanted} ${n}`;
          }
          const pair: TableField = { id: there, name: fieldName(base, pairName), type, relation: { id: rel, side: "b", database: d.id, field: here } };
          await changeFields(tx, s, o, [...base, pair]);
          if (!own) await changeFields(tx, s, d, [...d.fields, f]);
          return f;
        });
      }
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        room(d.fields.length + 1);
        const f: TableField = { id: newId("fld"), name: fieldName(d.fields, input.name), type, ...(hasOptions({ type }) ? { options: newOptions(input.options ?? []) } : {}), ...(type === "formula" ? { formula: readFormula(input.formula ?? "", d.fields) } : {}), ...(type === "total" ? { total: readTotal(input.total) } : {}), ...(type === "lookup" ? { lookup: readLookup(input.lookup) } : {}), ...(type === "number" || type === "formula" ? readFormat(input.format) : {}), ...readDescription(input.description) };
        await mustWork(tx, s, d, [...d.fields, f], f.id);
        await changeFields(tx, s, d, [...d.fields, f]);
        return f;
      });
    },

    /** Renames a field, and changes its choices: `options` renames them by ID, and leaves out those to remove. */
    async updateField(session: Session | null, id: string, fieldId: string, input: { name: string; options?: { id: string; name: string }[] | undefined; add?: string[] | undefined; formula?: string | undefined; total?: TotalInput | undefined; lookup?: { via: string; of?: string | undefined } | undefined; /** Empty takes it off, and without it, it stays. */ description?: string | undefined; format?: string | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const f = fieldOf(d, fieldId);
        const next: TableField = { ...f, name: fieldName(d.fields, input.name, fieldId) };
        if (f.type === "formula" && input.formula !== undefined && input.formula.trim() !== toNames(f.formula ?? "", d.fields)) next.formula = readFormula(input.formula, d.fields);
        // The same as before may not work at the moment, as when the other database is in the trash. That's no reason to refuse a new name.
        if (f.type === "total" && input.total && !(input.total.via === f.total?.via && (input.total.of || undefined) === f.total.of && (!input.total.of || input.total.how === f.total.how))) next.total = readTotal(input.total);
        if (f.type === "lookup" && input.lookup && !(input.lookup.via === f.lookup?.via && input.lookup.of === f.lookup.of)) next.lookup = readLookup(input.lookup);
        if (input.description !== undefined) {
          delete next.description;
          Object.assign(next, readDescription(input.description));
        }
        if (input.format !== undefined && (f.type === "number" || f.type === "formula")) {
          delete next.format;
          Object.assign(next, readFormat(input.format));
        }
        if (next.formula !== f.formula || next.total !== f.total || next.lookup !== f.lookup) await mustWork(tx, s, d, d.fields.map((x) => (x.id === fieldId ? next : x)), fieldId);
        if (hasOptions(f) && (input.options || input.add?.length)) {
          const wanted = input.options ?? f.options!;
          const kept = f.options!.flatMap((o) => {
            const name = wanted.find((w) => w.id === o.id)?.name.replace(/\s+/g, " ").trim();
            return name ? [{ id: o.id, name: optional(name, "A choice", TABLE_LIMITS.option) }] : [];
          });
          const rows = await rowsOf(tx, id);
          for (const o of f.options!.filter((x) => !kept.some((k) => k.id === x.id))) {
            const n = rows.filter((r) => !r.deletedAt && each(r.data[fieldId]).includes(o.id)).length;
            if (n) throw new TeamError("invalid", `“${o.name}” is chosen in ${n === 1 ? "1 row" : `${n} rows`}. Change ${n === 1 ? "it" : "them"} first, then remove it.`);
            const used = d.templates.find((t) => each(t.data[fieldId]).includes(o.id));
            if (used) throw new TeamError("invalid", `“${o.name}” is chosen in the template “${used.name}”. Change that first, then remove it.`);
          }
          const names = [...kept.map((o) => o.name), ...(input.add ?? []).map((a) => a.replace(/\s+/g, " ").trim()).filter(Boolean)];
          if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new TeamError("invalid", "Two choices have the same name.");
          const more = newOptions(names.slice(kept.length))!;
          if (kept.length + more.length > TABLE_LIMITS.options) throw new TeamError("invalid", `There can be ${TABLE_LIMITS.options} choices at most.`);
          next.options = [...kept, ...more];
          // Rows in the trash don't stand in the way: not everyone can get at them. They lose it, and their history says so.
          for (const r of rows) {
            const left = each(r.data[fieldId]).filter((id) => kept.some((o) => o.id === id));
            if (!r.deletedAt || left.length === each(r.data[fieldId]).length) continue;
            const was = display(r.data[fieldId], f, { person: person(s), link: () => undefined });
            if (left.length) r.data[fieldId] = left;
            else delete r.data[fieldId];
            await core.log(tx, s, { kind: "row", id: r.id }, "cell", { from: `${f.name}, which was “${was}”`, to: null });
          }
          // Search looks through the names of choices.
          const fields = d.fields.map((x) => (x.id === fieldId ? next : x));
          await save(tx, rows.filter((r) => searchText(r.name, r.data, fields) !== r.search), fields);
        }
        await changeFields(tx, s, d, d.fields.map((x) => (x.id === fieldId ? next : x)));
      });
    },

    async moveField(session: Session | null, id: string, fieldId: string, by: -1 | 1): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const at = d.fields.indexOf(fieldOf(d, fieldId));
        const to = at + by;
        if (to < 0 || to >= d.fields.length) return;
        const fields = [...d.fields];
        [fields[at], fields[to]] = [fields[to]!, fields[at]!];
        await changeFields(tx, s, d, fields);
      });
    },

    /**
     * Changes what kind of field it is. If some values can't be said exactly in
     * the new kind, nothing happens until it's `confirmed`: it returns how many,
     * the text field that will keep what they were, and what to confirm with.
     * That stands for those exact values, so if they've changed since, it asks again.
     */
    async changeType(session: Session | null, id: string, fieldId: string, to: string, confirmed?: string): Promise<{ changed: true } | { changed: false; kept: number; filled: number; keptAs: string; confirm: string }> {
      const s = core.allow(session, "editor");
      const type = checkType(to);
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const f = fieldOf(d, fieldId);
        if (f.type === type) return { changed: true };
        if (isFixed(f.type) || isFixed(type)) throw new TeamError("invalid", "Files, rows and fields that are worked out can't become another kind, or the other way round. Add a new field instead.");
        // Templates hold values too, so they change with the rows.
        const rows: Row[] = [...(await rowsOf(tx, id)), ...d.templates.map((t) => ({ id: t.id, name: t.title, data: t.data }))].filter((r) => r.data[fieldId] !== undefined);
        const refs = f.type === "link" ? await core.resolve(s, rows.map((r) => pointer(String(r.data[fieldId]))), tx) : new Map<string, EntityRef>();
        // Everyone will read this text, so it can't give away what only some may see.
        const label = (p: string) => (OPEN_KINDS.includes(pointer(p).kind) && !refs.get(p)?.isPrivate && refs.get(p)?.title) || (pointer(p).kind === "user" ? person(s)(pointer(p).id) : pointer(p).kind);
        const next: TableField = { id: fieldId, name: f.name, type, ...(f.description ? { description: f.description } : {}) };
        // Between one choice and several, the choices stay what they are, with the ones nobody uses.
        const o = optionsFor({ ...next, options: hasOptions(f) && hasOptions(next) ? f.options : [] });
        const reader: Reader = { people: people(s), option: o.option };
        const read = rows.map((r) => {
          const v = r.data[fieldId]!;
          const was = toText(v, f, { person: person(s), label });
          if (hasOptions(f) && hasOptions(next)) return { r, was, value: type === "choices" ? each(v) : each(v).length === 1 ? each(v)[0] : undefined, same: true };
          if (isNumeric(f.type) && isNumeric(type)) return { r, was, value: sameNumber(v, type), same: true };
          return { r, was, value: fromText(was, type, reader) ?? undefined, same: false };
        });
        // A link says all that its text did, as long as it leads somewhere: the name is looked up again.
        const led = type === "link" ? await core.resolve(s, read.flatMap((x) => (x.value === undefined ? [] : [pointer(String(x.value))])), tx) : new Map<string, EntityRef>();
        const plan = read.map((x) => {
          const alone = findMentions(x.was)[0];
          const link = type === "link" && alone && mentionToken(alone) === x.was && led.has(String(x.value));
          return { ...x, exact: x.value !== undefined && (x.same || type === "text" || link || toText(x.value, { ...next, options: o.options }, { person: person(s), label }) === x.was) };
        });
        if (hasOptions(next)) next.options = o.options;
        const lossy = plan.filter((p) => !p.exact);
        let fields = d.fields.map((x) => (x.id === fieldId ? next : x));
        let keep: TableField | undefined;
        if (lossy.length) {
          let keptAs = `${f.name.slice(0, 60)} (before)`;
          for (let n = 2; d.fields.some((x) => x.name.toLowerCase() === keptAs.toLowerCase()); n++) keptAs = `${f.name.slice(0, 60)} (before ${n})`;
          const confirm = createHash("sha256").update(JSON.stringify([f, type, keptAs, rows.length, lossy.map((p) => [p.r.id, p.was])])).digest("hex").slice(0, 32);
          if (confirmed !== confirm) return { changed: false, kept: lossy.length, filled: rows.length, keptAs, confirm };
          room(d.fields.length + 1);
          keep = { id: newId("fld"), name: keptAs, type: "text" };
          fields = fields.flatMap((x) => (x.id === fieldId ? [x, keep!] : [x]));
        }
        const now = plan.map((p) => {
          const data = { ...p.r.data };
          if (p.value === undefined) delete data[fieldId];
          else data[fieldId] = p.value;
          if (keep && !p.exact) data[keep.id] = p.was;
          return { ...p.r, data };
        });
        const templates = new Set(d.templates.map((t) => t.id));
        await save(tx, now.filter((r) => !templates.has(r.id)), fields);
        await changeTemplates(tx, id, d.templates.map((t) => ({ ...t, data: now.find((r) => r.id === t.id)?.data ?? t.data })));
        // What a row points at can change with it. Nobody new is being told anything, though.
        for (const [i, r] of now.entries()) if (!templates.has(r.id) && (pointsAt(plan[i]!.r.data[fieldId], f) || pointsAt(r.data[fieldId], next) || (keep && pointsAt(r.data[keep.id], keep)))) await record(tx, s, fields, r, true);
        await changeFields(tx, s, d, fields);
        return { changed: true };
      });
    },

    /** Deletes a field and everything in it. One for linked rows goes together with its other half. */
    async removeField(session: Session | null, id: string, fieldId: string): Promise<void> {
      const s = core.allow(session, "editor");
      const relation = (await one(s, id)).fields.find((f) => f.id === fieldId)?.relation;
      await db.transaction(async (tx) => {
        if (relation) {
          const { d, o } = await holdBoth(tx, s, id, relation.database);
          fieldOf(d, fieldId);
          const left = (x: DatabaseRow) => x.fields.filter((f) => f.relation?.id !== relation.id);
          await tx.delete(rowLinks).where(eq(rowLinks.relation, relation.id));
          await changeFields(tx, s, d, left(d));
          if (o.id !== d.id) await changeFields(tx, s, o, left(o));
          return;
        }
        const d = await hold(tx, s, id);
        const f = fieldOf(d, fieldId);
        const fields = d.fields.filter((x) => x.id !== fieldId);
        const had = (await rowsOf(tx, id)).filter((r) => r.data[fieldId] !== undefined);
        const now = had.map((r) => ({ ...r, data: Object.fromEntries(Object.entries(r.data).filter(([k]) => k !== fieldId)) }));
        await save(tx, now, fields);
        await changeTemplates(tx, id, d.templates.map((t) => ({ ...t, data: Object.fromEntries(Object.entries(t.data).filter(([k]) => k !== fieldId)) })));
        for (const [i, r] of had.entries()) if (pointsAt(r.data[fieldId], f)) await record(tx, s, fields, now[i]!);
        await changeFields(tx, s, d, fields);
      });
    },

    /** How many rows have something in each field, for asking before deleting one. */
    async filled(session: Session | null, id: string): Promise<Record<string, number>> {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const rows = await withLinks(db, s, d, await rowsOf(db, id));
      return Object.fromEntries(d.fields.map((f) => [f.id, rows.filter((r) => r.data[f.id] !== undefined).length]));
    },

    /** These rows, with what's in them as words. Links to `leaveOut` aren't repeated. */
    async facts(session: Session | null, rowIds: string[], leaveOut: Pointer): Promise<{ id: string; title: string; database: { id: string; name: string }; facts: { name: string; value: string }[] }[]> {
      const s = core.allow(session, "viewer");
      if (!rowIds.length) return [];
      const found = await db.select({ r: tableRows, d: databases }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), inArray(tableRows.id, rowIds))).orderBy(asc(databases.name), desc(tableRows.updatedAt));
      const kinds = new Map<string, Ready>();
      for (const { d } of found) if (!kinds.has(d.id)) kinds.set(d.id, await ready(db, s, d));
      const all = await Promise.all(found.map(async (x) => ({ d: kinds.get(x.d.id)!, r: (await kinds.get(x.d.id)!.fill(db, s, [x.r]))[0]! })));
      const { words } = await wordsFor(s, [...kinds.values()].flatMap((d) => d.fields), all.map((x) => x.r));
      return all.map(({ r, d }) => ({
        id: r.id,
        title: titled(r.name),
        database: { id: d.id, name: d.name },
        facts: d.fields.flatMap((f) => (r.data[f.id] === undefined || r.data[f.id] === `${leaveOut.kind}:${leaveOut.id}` ? [] : [{ name: f.name, value: kindOf(f) === "text" && !["url", "email", "phone"].includes(f.type) ? plainText(String(r.data[f.id]), 200) : display(r.data[f.id], f, words) }])),
      }));
    },

    /** Databases whose rows can point at something. */
    async linkable(session: Session | null): Promise<{ id: string; name: string }[]> {
      const s = core.allow(session, "viewer");
      const all = await db.select().from(databases).where(ours(s)).orderBy(asc(databases.name));
      return all.filter((d) => d.fields.some((f) => f.type === "link")).map((d) => ({ id: d.id, name: d.name }));
    },

    /** A database for deals: a row for each, and a board to move them along. It's like any other from then on. */
    async createPipeline(session: Session | null, name = "Deals"): Promise<DatabaseRow> {
      const s = core.allow(session, "editor");
      const field = (n: string, type: FieldType, options?: string[]): TableField => ({ id: newId("fld"), name: n, type, ...(options ? { options: newOptions(options) } : {}) });
      const stage = field("Stage", "choice", ["Lead", "Proposal", "Negotiation", "Won", "Lost"]);
      const fields = [stage, field("With", "link"), field("Value", "number"), field("Expected by", "date"), field("Looked after by", "person")];
      return db.transaction(async (tx) => {
        const [d] = await tx.insert(databases).values({ id: newId("dbs"), workspaceId: s.workspaceId, name: required(name, "The name", 80), fields, createdBy: s.user.id }).returning();
        await tx.insert(tableViews).values({ id: newId("viw"), databaseId: d!.id, name: "Pipeline", config: { layout: "board", filters: [], sorts: [], groupBy: stage.id } });
        await tell(tx, s, d!.id);
        return d!;
      });
    },

    async addRow(session: Session | null, id: string, input: { name: string; data?: Record<string, CellValue | null> | undefined; /** Something the row is about, for the first field that takes links. */ about?: Pointer | undefined; /** What it starts with. */ templateId?: string | undefined }): Promise<TableRow> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const template = input.templateId ? d.templates.find((t) => t.id === input.templateId) : undefined;
        if (input.templateId && !template) throw new TeamError("not_found", "That template doesn't exist any more.");
        // Its values were checked when it was made. A link in it still shows only to those who may see what it points at.
        const data: RowData = { ...template?.data };
        const link = input.about && d.fields.find((f) => f.type === "link");
        if (input.about && !link) throw new TeamError("invalid", "That database has no field for links any more.");
        for (const [k, v] of Object.entries({ ...input.data, ...(link ? { [link.id]: `${input.about!.kind}:${input.about!.id}` } : {}) })) {
          const value = await check(tx, s, fieldOf(d, k), v, undefined);
          if (value !== null) data[k] = value;
          else delete data[k];
        }
        const [row] = await insert(tx, s, d, [{ name: optional(input.name || template?.title || "", "The name", 200), data }], !!template);
        await core.log(tx, s, { kind: "row", id: row!.id }, "created");
        for (const f of d.fields) if (f.type === "person" && data[f.id]) await core.notify(tx, s, String(data[f.id]), "assigned", { kind: "row", id: row!.id }, titled(row!.name));
        await tell(tx, s, id);
        return row!;
      });
    },

    /** Copies rows with everything in them, links to other rows too. Discussions and history stay with the ones they're about. */
    async duplicate(session: Session | null, id: string, rowIds: string[]): Promise<TableRow[]> {
      const s = core.allow(session, "editor");
      if (rowIds.length > TABLE_LIMITS.page) throw new TeamError("invalid", `Copy ${TABLE_LIMITS.page} rows at most at once.`);
      return db.transaction(async (tx) => {
        const d = await holdLinked(tx, s, id);
        const rows = await live(tx, id, rowIds);
        // Whoever they mention was told by the first one.
        const made = await insert(tx, s, d, rows.map((r) => ({ name: `${r.name.slice(0, 193)}${r.name ? " (copy)" : ""}`, data: r.data })), true);
        const copyOf = new Map(rows.map((r, i) => [r.id, made[i]!.id]));
        for (const b of rows.length ? await tx.select().from(rowBodies).where(inArray(rowBodies.rowId, rows.map((r) => r.id))) : []) {
          if (!b.text.trim()) continue;
          const to = made.find((m) => m.id === copyOf.get(b.rowId))!;
          const doc = new Y.Doc();
          doc.getText(BODY).insert(0, b.text);
          await tx.insert(rowBodies).values({ rowId: to.id, text: b.text, seq: 1 });
          await tx.insert(rowUpdates).values({ rowId: to.id, seq: 1, data: Y.encodeStateAsUpdate(doc) });
          await record(tx, s, d.fields, to, true);
        }
        // All read before any are made: in a database linked to itself, the other field would find the new ones too.
        const linked = [];
        // A copy isn't linked to rows this person can't change, as that would change those.
        const closed = new Set((await ready(tx, s, d)).fields.flatMap((f) => (f.closed ? [f.id] : [])));
        for (const f of d.fields) {
          if (!f.relation || !rows.length || closed.has(f.id)) continue;
          const own = f.relation.side;
          linked.push({ f, relation: f.relation, links: await tx.select().from(rowLinks).where(and(eq(rowLinks.relation, f.relation.id), inArray(rowLinks[own], rows.map((r) => r.id)))).orderBy(asc(rowLinks.number)) });
        }
        for (const { f, relation, links } of linked) {
          const [own, far] = relation.side === "a" ? (["a", "b"] as const) : (["b", "a"] as const);
          if (!links.length) continue;
          const others = [...new Set(links.map((l) => l[far]))];
          // In one order, like `point`, so nobody adds links to them meanwhile.
          await tx.select({ id: tableRows.id }).from(tableRows).where(inArray(tableRows.id, others)).orderBy(asc(tableRows.id)).for("update");
          const values = links.map((l) => ({ relation: l.relation, a: l.a, b: l.b, [own]: copyOf.get(l[own])! }));
          await tx.insert(rowLinks).values(values).onConflictDoNothing();
          await tx.update(tableRows).set({ updatedAt: sql`now()`, updatedBy: s.user.id }).where(inArray(tableRows.id, others));
          const [most] = await tx.select({ n: count() }).from(rowLinks).where(and(eq(rowLinks.relation, relation.id), inArray(rowLinks[far], others))).groupBy(rowLinks[far]).orderBy(desc(count())).limit(1);
          if (most && most.n > TABLE_LIMITS.linked) throw new TeamError("invalid", `${f.name}: a row can be linked to ${TABLE_LIMITS.linked.toLocaleString("en-GB")} others at most, and one would have more.`);
          if (relation.database !== id) await tell(tx, s, relation.database);
        }
        for (const r of made) await core.log(tx, s, { kind: "row", id: r.id }, "created");
        await tell(tx, s, id);
        return made;
      });
    },

    /**
     * Puts copied cells in from one cell on: the first line in the first of `rowIds`,
     * and across `fieldIds`. Lines past the last row become new rows. Everything
     * goes in, or nothing if something doesn't fit. Fields that can't be typed into are left alone.
     */
    async paste(session: Session | null, id: string, input: { rowIds: string[]; fieldIds: string[]; cells: string[][] }): Promise<{ changed: number; added: number; skipped: string[] }> {
      const s = core.allow(session, "editor");
      const { cells, fieldIds } = input;
      const wide = Math.max(0, ...cells.map((l) => l.length));
      if (cells.length * wide > TABLE_LIMITS.pasted) throw new TeamError("invalid", `Paste ${TABLE_LIMITS.pasted.toLocaleString("en-GB")} cells at most at once. For more, import a CSV file.`);
      if (cells.some((l) => l.slice(fieldIds.length).some((c) => c.trim()))) throw new TeamError("invalid", "Nothing was pasted. That has more columns than there are fields from here on.");
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const rows = await live(tx, id, input.rowIds.slice(0, cells.length));
        const fields = fieldIds.slice(0, wide).map((x): TableField => (x === NAME ? { id: NAME, name: "Name", type: "text" } : fieldOf(d, x)));
        const fixed = (f: TableField) => isComputed(f.type) || f.type === "rows";
        const options = new Map(fields.filter(hasOptions).map((f) => [f.id, optionsFor(f)]));
        const everyone = people(s);
        const problems: string[] = [];
        // Choices that are new are added, as they are by an import.
        const plan: { row: TableRow | undefined; values: Edit["values"] }[] = [];
        for (const [i, line] of cells.entries()) {
          const row = rows[i];
          const values: Edit["values"] = [];
          for (const [j, f] of fields.entries()) {
            if (line[j] === undefined || fixed(f)) continue;
            const text = line[j];
            if (f.id === NAME) {
              if (text.trim().length > 200) problems.push(`Line ${i + 1}, Name: longer than 200 characters.`);
              values.push([NAME, text.trim()]);
              continue;
            }
            const now = options.get(f.id);
            const v = fromText(text, f.type, { people: everyone, option: (o) => now?.option(o), format: f.format });
            if (v === undefined) problems.push(`Line ${i + 1}, ${f.name}: “${text.trim().slice(0, 40)}” isn't ${EXPECTED[f.type]}.`);
            else
              try {
                values.push([f.id, await check(tx, s, now ? { ...f, options: now.options } : f, v, row?.data[f.id])]);
              } catch (e) {
                if (!(e instanceof TeamError)) throw e;
                problems.push(`Line ${i + 1}, ${e.message}`);
              }
          }
          plan.push({ row, values });
        }
        if (problems.length) throw new TeamError("invalid", `Nothing was pasted. ${problems.slice(0, 5).join(" ")}${problems.length > 5 ? ` And ${problems.length - 5} more like this.` : ""}`);
        const next = d.fields.map((f) => (options.has(f.id) ? { ...f, options: options.get(f.id)!.options } : f));
        const now = { ...d, fields: next };
        await changeFields(tx, s, d, next);
        const changed = await several(tx, s, now, plan.flatMap((p) => (p.row ? [{ row: p.row, values: p.values }] : [])));
        const more = plan.filter((p) => !p.row && p.values.some(([, v]) => v !== null && v !== ""));
        const made = more.length ? await insert(tx, s, now, more.map((p) => ({ name: String(p.values.find(([f]) => f === NAME)?.[1] ?? ""), data: Object.fromEntries(p.values.filter((x): x is [string, CellValue] => x[0] !== NAME && x[1] !== null)) }))) : [];
        for (const r of made) await core.log(tx, s, { kind: "row", id: r.id }, "created");
        const given = new Map<string, TableRow[]>();
        for (const r of made) for (const who of new Set(next.filter((f) => f.type === "person" && r.data[f.id]).map((f) => String(r.data[f.id])))) given.set(who, [...(given.get(who) ?? []), r]);
        await tellGiven(tx, s, given);
        return { changed, added: made.length, skipped: fields.filter(fixed).map((f) => f.name) };
      });
    },

    /** Puts what one row has in a field in other rows too. */
    async fill(session: Session | null, id: string, fieldId: string, fromId: string, rowIds: string[]): Promise<number> {
      const s = core.allow(session, "editor");
      if (rowIds.length > TABLE_LIMITS.pasted) throw new TeamError("invalid", `Fill ${TABLE_LIMITS.pasted.toLocaleString("en-GB")} rows at most at once.`);
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        if (fieldId !== NAME) {
          const f = fieldOf(d, fieldId);
          if (isComputed(f.type) || f.type === "rows") throw new TeamError("invalid", `${f.name}: this can't be filled in from another row.`);
        }
        const [from] = await live(tx, id, [fromId]);
        const rows = await live(tx, id, rowIds.filter((x) => x !== fromId));
        const n = await several(tx, s, d, rows.map((row) => ({ row, values: [[fieldId, fieldId === NAME ? from!.name : (from!.data[fieldId] ?? null)]] })));
        if (n) await tell(tx, s, id);
        return n;
      });
    },

    /** Keeps what a row has as something to start new ones with, or puts it in place of an earlier template. Links to other rows aren't part of it. */
    async saveTemplate(session: Session | null, id: string, rowId: string, input: { name: string; templateId?: string | undefined }): Promise<RowTemplate> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const [row] = await live(tx, id, [rowId]);
        const old = d.templates.find((t) => t.id === input.templateId);
        if (input.templateId && !old) throw new TeamError("not_found", "That template doesn't exist any more.");
        const name = required(input.name || old?.name || "", "The template's name", 80);
        if (d.templates.some((t) => t !== old && t.name.toLowerCase() === name.toLowerCase())) throw new TeamError("conflict", `There's already a template called “${name}”.`);
        if (!old && d.templates.length >= TABLE_LIMITS.templates) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.templates} templates at most.`);
        const next: RowTemplate = { id: old?.id ?? newId("tpl"), name, title: row!.name, data: row!.data };
        await changeTemplates(tx, id, old ? d.templates.map((t) => (t === old ? next : t)) : [...d.templates, next]);
        await tell(tx, s, id);
        return next;
      });
    },
    async removeTemplate(session: Session | null, id: string, templateId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        await changeTemplates(tx, id, d.templates.filter((t) => t.id !== templateId));
        await tell(tx, s, id);
      });
    },

    /** Changes one cell. `fieldId` is `NAME` for the row's name. */
    async setCell(session: Session | null, id: string, rowId: string, fieldId: string, value: CellValue | null): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        await change(tx, s, d, rowId, fieldId, value);
        await tell(tx, s, id);
      });
    },

    /**
     * Reads values written as text, by the name or ID of their field, as they'd go in a row. Changes nothing.
     * With a row, `was` is what it has now. Choices have to be ones the field has already.
     */
    async readValues(session: Session | null, id: string, rowId: string | null, values: Record<string, string>): Promise<{ id: string; label: string; value: CellValue | null; text: string; was: CellValue | null; wasText: string }[]> {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const [row] = rowId ? await db.select().from(tableRows).where(liveRow(id, rowId)) : [];
      if (rowId && !row) throw noRow();
      const words = { person: person(s), link: () => undefined };
      const everyone = people(s);
      const out = [];
      for (const [key, text] of Object.entries(values)) {
        if (key.trim().toLowerCase() === NAME) {
          const name = optional(text, "The name", 200);
          out.push({ id: NAME, label: "Name", value: name, text: name, was: row?.name ?? null, wasText: row?.name ?? "" });
          continue;
        }
        const f = d.fields.find((x) => x.id === key) ?? d.fields.find((x) => x.name.toLowerCase() === key.trim().toLowerCase());
        if (!f) throw new TeamError("invalid", `There's no field called “${key.slice(0, 80)}”. There are: ${["Name", ...d.fields.map((x) => x.name)].join(", ")}.`);
        if (isFixed(f.type) || f.type === "link") throw new TeamError("invalid", `${f.name} can't be filled in with text.`);
        const read = fromText(text, f.type, { people: everyone, option: (name) => f.options?.find((o) => o.name.toLowerCase() === name.toLowerCase())?.id, format: f.format });
        if (read === undefined) throw new TeamError("invalid", `${f.name}: “${text.trim().slice(0, 40)}” isn't ${EXPECTED[f.type]}.${hasOptions(f) ? ` The choices are: ${(f.options ?? []).map((o) => o.name).join(", ")}.` : ""}`);
        const was = row?.data[f.id] ?? null;
        const value = await check(db, s, f, read, was ?? undefined);
        const say = (v: CellValue | null) => (v === null ? "" : display(v, f, words));
        out.push({ id: f.id, label: f.name, value, text: say(value), was, wasText: say(was) });
      }
      return out;
    },

    /** The database a row is in. */
    async whereIs(session: Session | null, rowId: string): Promise<string> {
      const s = core.allow(session, "viewer");
      const [r] = await findRows(db).where(and(ourRows(s), eq(tableRows.id, rowId)));
      if (!r) throw noRow();
      return r.databaseId;
    },

    /** Changes several cells of a row at once, if each still has what it had in `was`. */
    async setCells(session: Session | null, id: string, rowId: string, values: Record<string, CellValue | null>, was: Record<string, CellValue | null>): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const [row] = await tx.select().from(tableRows).where(liveRow(id, rowId));
        if (!row) throw noRow();
        const now = (f: string) => (f === NAME ? row.name : row.data[f]);
        if (Object.keys(values).some((f) => !sameValue(now(f), was[f] ?? undefined))) throw new TeamError("conflict", "The row has changed since this was drafted. Reject this and ask again.");
        const next: Edit["values"] = [];
        for (const [f, v] of Object.entries(values)) next.push([f, f === NAME ? v : await check(tx, s, fieldOf(d, f), v, row.data[f])]);
        await several(tx, s, d, [{ row, values: next }]);
        await tell(tx, s, id);
      });
    },

    /**
     * Moves a row to other days, keeping how long it takes: both its dates move by
     * the same number of days. With `end`, only the day it ends does.
     */
    async moveDays(session: Session | null, id: string, rowId: string, o: { dateBy: string; endBy?: string | undefined; days: number; end?: boolean | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      if (!Number.isInteger(o.days) || Math.abs(o.days) > 40_000) throw new TeamError("invalid", "That's too far away.");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const [r] = await tx.select().from(tableRows).where(liveRow(id, rowId));
        if (!r) throw noRow();
        const ends = o.endBy && o.endBy !== o.dateBy ? [o.endBy] : [];
        if ([o.dateBy, ...ends].some((f) => fieldOf(d, f).type !== "date")) throw new TeamError("invalid", "This view's dates have changed. Reload the page and try again.");
        const now = daysIn(r, o);
        if (!now) throw new TeamError("invalid", "That row has no date any more.");
        const moved = (day: string) => {
          const to = new Date(Date.parse(`${day}T00:00:00Z`) + o.days * DAY).toISOString().slice(0, 10);
          if (!isDay(to)) throw new TeamError("invalid", "That's too far away.");
          return to;
        };
        if (o.end) {
          if (!ends.length) throw new TeamError("invalid", "This view has no field for the day a row ends.");
          const to = moved(now.to);
          // With no start to stay after, the end can go anywhere.
          await change(tx, s, d, rowId, ends[0]!, r.data[o.dateBy] !== undefined && to < now.from ? now.from : to);
        } else for (const f of [o.dateBy, ...ends]) if (r.data[f] !== undefined) await change(tx, s, d, rowId, f, moved(String(r.data[f])));
        await tell(tx, s, id);
      });
    },

    /** Rows to choose from by name, the newest first. Leaves out those already linked to a row through a pair of fields. */
    async named(session: Session | null, id: string, q: string, not?: { row: string; relation: string; side: "a" | "b" }): Promise<EntityRef[]> {
      const s = core.allow(session, "viewer");
      const [own, other] = not?.side === "b" ? [rowLinks.b, rowLinks.a] : [rowLinks.a, rowLinks.b];
      const linked = not && notInArray(tableRows.id, db.select({ id: other }).from(rowLinks).where(and(eq(rowLinks.relation, not.relation), eq(own, not.row))));
      return (await findRows(db).where(and(ourRows(s), eq(tableRows.databaseId, id), q.trim() ? ilike(tableRows.name, like(q.trim())) : undefined, linked)).orderBy(desc(tableRows.number)).limit(20)).map(rowRef);
    },

    /**
     * Adds one thing to a field that holds several, or takes it out: a file, or a
     * row of the database the field links to. Others can do the same at once.
     */
    async point(session: Session | null, id: string, rowId: string, fieldId: string, to: string, on: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await holdLinked(tx, s, id, fieldId);
        const f = fieldOf(d, fieldId);
        const [r] = await tx.select().from(tableRows).where(liveRow(id, rowId));
        if (!r) throw noRow();
        const p = pointer(to);
        if (f.type === "files") {
          const now = each(r.data[fieldId]);
          await change(tx, s, d, rowId, fieldId, on ? [...now, to] : now.filter((x) => x !== to));
        } else if (f.relation && p.kind === "row") {
          const [other] = await tx.select({ id: tableRows.id, name: tableRows.name, fields: databases.fields, isPrivate: databases.isPrivate, createdBy: databases.createdBy }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), eq(tableRows.id, p.id), eq(tableRows.databaseId, f.relation.database)));
          if (!other) throw noRow();
          if (!canChange(s, other)) throw onlyTheirs(s, other);
          const link = f.relation.side === "a" ? { a: rowId, b: other.id } : { a: other.id, b: rowId };
          if (on) {
            // The same can be done from the other database at once. In one order, so two of these never wait for each other.
            await tx.select({ id: tableRows.id }).from(tableRows).where(inArray(tableRows.id, [link.a, link.b])).orderBy(asc(tableRows.id)).for("update");
            if ((await tx.select({ a: rowLinks.a }).from(rowLinks).where(and(eq(rowLinks.relation, f.relation.id), eq(rowLinks.a, link.a), eq(rowLinks.b, link.b)))).length) return;
            for (const [at, who, name] of [[rowLinks.a, link.a, f.relation.side === "a" ? r.name : other.name], [rowLinks.b, link.b, f.relation.side === "a" ? other.name : r.name]] as const) {
              const [n] = await tx.select({ n: count() }).from(rowLinks).where(and(eq(rowLinks.relation, f.relation.id), eq(at, who)));
              if (n!.n >= TABLE_LIMITS.linked) throw new TeamError("invalid", `“${titled(name)}” is linked to ${TABLE_LIMITS.linked.toLocaleString("en-GB")} rows already, which is the most it can be.`);
            }
          }
          const done = on
            ? await tx.insert(rowLinks).values({ relation: f.relation.id, ...link }).onConflictDoNothing().returning()
            : await tx.delete(rowLinks).where(and(eq(rowLinks.relation, f.relation.id), eq(rowLinks.a, link.a), eq(rowLinks.b, link.b))).returning();
          if (!done.length) return;
          await tx.update(tableRows).set({ updatedAt: sql`now()`, updatedBy: s.user.id }).where(inArray(tableRows.id, [rowId, other.id]));
          // Both rows changed, so both say so.
          const pair = other.fields.find((x) => x.id === f.relation!.field);
          // A row's history is for everyone who can see the row, so it doesn't name one from a private database.
          const say = (name: string, isPrivate: boolean) => `${on ? "added" : "took out"} ${isPrivate && f.relation!.database !== id ? "a row of a private database" : `“${titled(name)}”`}`;
          await core.log(tx, s, { kind: "row", id: rowId }, "linked", { from: f.name, to: say(other.name, other.isPrivate) });
          if (pair) await core.log(tx, s, { kind: "row", id: other.id }, "linked", { from: pair.name, to: say(r.name, d.isPrivate) });
          if (f.relation.database !== id) await tell(tx, s, f.relation.database);
        } else throw new TeamError("invalid", `${f.name}: this field has changed. Reload the page and try again.`);
        await tell(tx, s, id);
      });
    },

    async row(session: Session | null, id: string, rowId: string, now?: Now) {
      const s = core.allow(session, "viewer");
      const { fill, ...d } = await ready(db, s, await one(s, id));
      const [plain] = await db.select().from(tableRows).where(liveRow(id, rowId));
      if (!plain) throw noRow();
      const r = (await fill(db, s, [plain], now))[0]!;
      const about: Pointer = { kind: "row", id: rowId };
      const [history, linked, { refs }, text] = await Promise.all([comments.history(s, about), core.linked(s, about), wordsFor(s, d.fields, [r]), bodyText(db, rowId)]);
      return { database: d, canChange: canChange(s, d), row: r, title: titled(r.name), text, history, linked, refs: Object.fromEntries(refs) };
    },

    async comment(session: Session | null, id: string, rowId: string, body: string, parentId?: string) {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const [r] = await db.select().from(tableRows).where(liveRow(id, rowId));
      if (!r) throw noRow();
      return comments.add(s, { kind: "row", id: rowId }, body, [r.createdBy, ...d.fields.flatMap((f) => (f.type === "person" && r.data[f.id] ? [String(r.data[f.id])] : []))], "databases", d.isPrivate ? [d.createdBy, ...(await core.shareAudience(db, "database", id))] : undefined, { parentId });
    },

    /** Puts a row in the trash. Whoever added it can, and admins. */
    async removeRow(session: Session | null, id: string, rowId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        const [r] = await tx.select().from(tableRows).where(liveRow(id, rowId));
        if (!r) throw noRow();
        if (r.createdBy !== s.user.id) core.allow(s, "admin");
        await tx.update(tableRows).set({ deletedAt: new Date(), deletedBy: s.user.id }).where(eq(tableRows.id, rowId));
        await core.hush(tx, s, "row", [rowId]);
        await tell(tx, s, id);
      });
    },

    /** What's written in a row, which people edit together like a note. These go by the row's ID alone. */
    body: {
      /** Everything after update `since`, merged into one. `since` 0 is all of it. */
      async pull(session: Session | null, rowId: string, since: number): Promise<{ seq: number; update: Uint8Array | null }> {
        const s = core.allow(session, "viewer");
        const [r] = await findRows(db).where(and(ourRows(s), eq(tableRows.id, rowId)));
        if (!r) throw noRow();
        const rows = await db.select().from(rowUpdates).where(and(eq(rowUpdates.rowId, rowId), gt(rowUpdates.seq, since))).orderBy(asc(rowUpdates.seq));
        const last = rows.at(-1);
        return last ? { seq: last.seq, update: Y.mergeUpdates(rows.map((x) => x.data)) } : { seq: since, update: null };
      },

      async push(session: Session | null, rowId: string, update: Uint8Array): Promise<{ seq: number }> {
        const s = core.allow(session, "editor");
        if (update.byteLength > LIMITS.noteUpdate) throw new TeamError("invalid", "That change is too large to save in one go.");
        return db.transaction(async (tx) => {
          const held = await holdBody(tx, s, rowId);
          const before = await tx.select().from(rowUpdates).where(eq(rowUpdates.rowId, rowId)).orderBy(asc(rowUpdates.seq));
          const doc = new Y.Doc();
          for (const u of before) Y.applyUpdate(doc, u.data);
          try {
            Y.applyUpdate(doc, update);
          } catch {
            throw new TeamError("invalid", "That change couldn't be read.");
          }
          const text = doc.getText(BODY).toString();
          if (text.length > LIMITS.note) throw new TeamError("invalid", "This row's text is too long. Move some of it to a note.");
          const seq = held.seq + 1;
          const compact = before.length >= COMPACT_AFTER;
          if (compact) await tx.delete(rowUpdates).where(eq(rowUpdates.rowId, rowId));
          await tx.insert(rowUpdates).values({ rowId, seq, data: compact ? Y.encodeStateAsUpdate(doc) : update });
          await tx.update(rowBodies).set({ seq, text, updatedAt: new Date() }).where(eq(rowBodies.rowId, rowId));
          if (text !== held.text) {
            await tx.update(tableRows).set({ updatedAt: sql`now()`, updatedBy: s.user.id }).where(eq(tableRows.id, rowId));
            await record(tx, s, held.d.fields, held.row);
          }
          await tellBody(tx, s, held.d, rowId);
          return { seq };
        });
      },

      /** Passes on where someone's cursor is. Nothing is stored. */
      async presence(session: Session | null, rowId: string, data: string): Promise<void> {
        const s = core.allow(session, "viewer");
        const [r] = await db.select({ d: databases }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), eq(tableRows.id, rowId)));
        if (!r) throw noRow();
        if (data.length <= 6000) await tellBody(db, s, r.d, rowId, data);
      },
    },

    /** The rows of a database with something written in them, and what that is. */
    async written(session: Session | null, id: string): Promise<{ name: string; text: string; updatedAt: Date }[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ name: tableRows.name, text: rowBodies.text, updatedAt: rowBodies.updatedAt }).from(rowBodies).innerJoin(tableRows, eq(tableRows.id, rowBodies.rowId)).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), eq(databases.id, id))).orderBy(asc(tableRows.number));
      return rows.filter((r) => r.text.trim()).map((r) => ({ ...r, name: titled(r.name) }));
    },

    /** Saves how the database is being looked at: over a view, or as a new one. */
    async saveView(session: Session | null, id: string, input: { viewId?: string | undefined; name?: string | undefined; config: SavedConfig }): Promise<TableViewRow> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        if (isDated(input.config.layout) && !d.fields.some((f) => f.type === "date")) throw new TeamError("invalid", `A ${input.config.layout} needs a date field to place rows by. Add one first.`);
        if (input.config.layout === "board" && !d.fields.some(canGroup)) throw new TeamError("invalid", "A board needs a choice or person field to make its columns from. Add one first.");
        const config = checkView(await ready(tx, s, d), input.config);
        const views = await tx.select().from(tableViews).where(eq(tableViews.databaseId, id));
        let saved: TableViewRow | undefined;
        if (input.viewId) [saved] = await tx.update(tableViews).set({ config, ...(input.name !== undefined ? { name: required(input.name, "The view's name", 80) } : {}) }).where(and(eq(tableViews.id, input.viewId), eq(tableViews.databaseId, id))).returning();
        else {
          if (views.length >= TABLE_LIMITS.views) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.views} views at most.`);
          [saved] = await tx.insert(tableViews).values({ id: newId("viw"), databaseId: id, name: required(input.name ?? "", "The view's name", 80), config, position: Math.max(0, ...views.map((v) => v.position)) + 1 }).returning();
        }
        if (!saved) throw new TeamError("not_found", "That view doesn't exist any more.");
        await tell(tx, s, id);
        return saved;
      });
    },

    async renameView(session: Session | null, id: string, viewId: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const clean = required(name, "The view's name", 80);
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        const done = await tx.update(tableViews).set({ name: clean }).where(and(eq(tableViews.id, viewId), eq(tableViews.databaseId, id))).returning();
        if (!done.length) throw new TeamError("not_found", "That view doesn't exist any more.");
        await core.tellFavourites(tx, s, "view", [viewId]);
        await tell(tx, s, id);
      });
    },

    /** Moves a view one place among the others, for everyone. */
    async moveView(session: Session | null, id: string, viewId: string, by: -1 | 1): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        const views = await tx.select().from(tableViews).where(eq(tableViews.databaseId, id)).orderBy(...inOrder);
        const at = views.findIndex((v) => v.id === viewId);
        if (at < 0) throw new TeamError("not_found", "That view doesn't exist any more.");
        const [moved] = views.splice(at, 1);
        views.splice(Math.max(0, at + by), 0, moved!);
        for (const [i, v] of views.entries()) if (v.position !== i + 1) await tx.update(tableViews).set({ position: i + 1 }).where(eq(tableViews.id, v.id));
        await tell(tx, s, id);
      });
    },

    async removeView(session: Session | null, id: string, viewId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        if ((await tx.delete(tableViews).where(and(eq(tableViews.id, viewId), eq(tableViews.databaseId, id))).returning()).length) {
          await core.tellFavourites(tx, s, "view", [viewId]);
          await core.forget(tx, "view", [viewId]);
        }
        await tell(tx, s, id);
      });
    },

    /** The rows a view shows, with every field, as a CSV file. */
    async exportCsv(session: Session | null, id: string, o: { viewId?: string | undefined; config?: SavedConfig | undefined } & Now = {}): Promise<{ name: string; csv: string }> {
      const s = core.allow(session, "viewer");
      const d = await ready(db, s, await one(s, id));
      const [view] = o.viewId ? await db.select().from(tableViews).where(and(eq(tableViews.id, o.viewId), eq(tableViews.databaseId, id))) : [];
      const rows = await look(s, d, checkView(d, o.config ?? view?.config ?? PLAIN_VIEW), o);
      const { words } = await wordsFor(s, d.fields, rows);
      const all = people(s);
      const cell = (v: CellValue | undefined, f: TableField): string => {
        if (v === undefined) return "";
        // As it is, not as it's shown, so nothing is rounded and it can be read again.
        if (typeof v === "number" && f.type !== "duration" && f.total?.how !== "percent") return String(v);
        if (f.type === "lookup") return display(v, f, words);
        // The ID comes along, so the file can be imported again.
        if (f.type === "link") return `${words.link(String(v)) ?? ""} (${v})`.trim();
        // Two people can share a name.
        if (isPointing(f)) return each(v).map((p) => inList(`${words.link(p) ?? ""} (${p})`.trim())).join(", ");
        if (f.type === "choices") return each(v).map((id) => inList(display([id], f, words))).join(", ");
        if (f.type === "person" && all.filter((p) => p.name === words.person(String(v))).length > 1) return all.find((p) => p.id === v)?.email ?? words.person(String(v));
        return display(v, f, words);
      };
      return { name: `${d.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "database"}.csv`, csv: toCsv([["Name", ...d.fields.map((f) => f.name)], ...rows.map((r) => [r.name, ...d.fields.map((f) => cell(r.data[f.id], f))])]) };
    },

    /**
     * Adds every row of a CSV file, or none if something in it doesn't fit.
     * Columns go to the fields with their names; others become text fields.
     * Without `id` it makes a new database.
     */
    async importCsv(session: Session | null, input: { id?: string | undefined; name?: string | undefined; /** For a new one. */ isPrivate?: boolean | undefined; bytes: Uint8Array }): Promise<{ id: string; rows: number }> {
      const s = core.allow(session, "editor");
      if (input.bytes.byteLength > TABLE_LIMITS.csv) throw new TeamError("invalid", `That file is too big. CSV files can be up to ${TABLE_LIMITS.csv / 1_000_000} MB.`);
      const table = parseCsv(csvText(input.bytes).replaceAll("\0", ""));
      if (!table) throw new TeamError("invalid", "That doesn't read as a CSV file: a quotation mark is never closed.");
      const [head, ...lines] = table;
      if (!head) throw new TeamError("invalid", "That file is empty.");
      if (lines.length > TABLE_LIMITS.rows) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.rows.toLocaleString("en-GB")} rows at most. That file has ${lines.length.toLocaleString("en-GB")}.`);
      return db.transaction(async (tx) => {
        const d = input.id ? await holdLinked(tx, s, input.id) : (await tx.insert(databases).values({ id: newId("dbs"), workspaceId: s.workspaceId, name: required((input.name ?? "").replace(/\.csv$/i, "").slice(0, 80), "The name", 80), isPrivate: input.isPrivate ?? false, createdBy: s.user.id }).returning())[0]!;
        const fields = d.fields.map((f) => ({ ...f }));
        const headers = head.map((h) => h.replace(/\s+/g, " ").trim());
        const named = headers.findIndex((h) => h.toLowerCase() === "name");
        const nameAt = named >= 0 ? named : headers.findIndex((h) => !fields.some((f) => f.name.toLowerCase() === h.toLowerCase()));
        const columns = headers.map((h, i) => {
          if (i === nameAt) return null;
          if (headers.findIndex((x) => x.toLowerCase() === h.toLowerCase()) !== i && h) throw new TeamError("invalid", `Two columns are called “${h}”.`);
          let f = fields.find((x) => x.name.toLowerCase() === h.toLowerCase());
          if (!f) {
            if (!h && lines.every((l) => !l[i]?.trim())) return null;
            room(fields.length + 1);
            fields.push((f = { id: newId("fld"), name: fieldName(fields, h || `Column ${i + 1}`), type: "text" }));
          }
          // Worked out again from what's imported.
          if (isComputed(f.type)) return null;
          return { f, i, options: hasOptions(f) ? optionsFor(f) : null };
        });
        room(fields.length);
        const problems: string[] = [];
        const everyone = people(s);
        const links = new Map<string, string>();
        // The rows that can be linked to, by name and by ID. A name that more than one has is left out.
        const targets = new Map<string, { byName: Map<string, string | undefined>; ids: Set<string> }>();
        for (const c of columns) {
          if (!c?.f.relation) continue;
          const all = await findRows(tx).where(and(ourRows(s), changeable(s), eq(tableRows.databaseId, c.f.relation.database)));
          const byName = new Map<string, string | undefined>();
          for (const r of all) byName.set(r.name.trim().toLowerCase(), byName.has(r.name.trim().toLowerCase()) ? undefined : `row:${r.id}`);
          targets.set(c.f.id, { byName, ids: new Set(all.map((r) => `row:${r.id}`)) });
        }
        const joins: { row: number; f: TableField; to: string[] }[] = [];
        const rows = lines.map((line, n) => {
          const data: RowData = {};
          const say = (what: string) => problems.push(`Row ${n + 2}, ${what}`);
          const name = nameAt >= 0 ? (line[nameAt] ?? "").trim() : "";
          if (name.length > 200) say("Name: longer than 200 characters.");
          if (line.length > headers.length && line.slice(headers.length).some((x) => x.trim())) say("has more cells than there are column names.");
          for (const c of columns) {
            if (!c) continue;
            const text = line[c.i] ?? "";
            const v = fromText(text, c.f.type, { people: everyone, option: (o) => c.options!.option(o), row: (name) => targets.get(c.f.id)?.byName.get(name.toLowerCase()), format: c.f.format });
            if (v === undefined) say(`${c.f.name}: “${text.trim().slice(0, 40)}” isn't ${EXPECTED[c.f.type]}.`);
            else if (v !== null && c.f.relation) {
              if (each(v).some((x) => !targets.get(c.f.id)!.ids.has(x))) say(`${c.f.name}: a row it links to isn't there.`);
              joins.push({ row: n, f: c.f, to: each(v) });
            } else if (v !== null) {
              data[c.f.id] = v;
              if (isPointing(c.f)) for (const x of each(v)) links.set(x, `Row ${n + 2}, ${c.f.name}: `);
            }
          }
          return { name, data };
        });
        if (links.size && !problems.length) {
          const seen = await core.resolve(s, [...links.keys()].map(pointer), tx);
          for (const [p, where] of links) if (!seen.has(p)) problems.push(`${where}that link goes nowhere you can see.`);
        }
        if (problems.length) throw new TeamError("invalid", `Nothing was imported. ${problems.slice(0, 5).join(" ")}${problems.length > 5 ? ` And ${problems.length - 5} more like this.` : ""}`);
        for (const c of columns) if (c?.options) c.f.options = c.options.options;
        await changeFields(tx, s, d, fields);
        const made = await insert(tx, s, { ...d, fields }, rows);
        const joined = joins.flatMap((j) => j.to.map((x) => ({ relation: j.f.relation!.id, ...(j.f.relation!.side === "a" ? { a: made[j.row]!.id, b: pointer(x).id } : { a: pointer(x).id, b: made[j.row]!.id }) })));
        // The rows at the other end have the same limit, and may be getting links from their own side.
        if (joined.length) await tx.select({ id: tableRows.id }).from(tableRows).where(inArray(tableRows.id, [...new Set(joins.flatMap((j) => j.to.map((x) => pointer(x).id)))])).orderBy(asc(tableRows.id)).for("update");
        for (const f of new Set(joins.map((j) => j.f))) {
          const far = f.relation!.side === "a" ? "b" : "a";
          const more = new Map<string, number>();
          for (const x of joined) if (x.relation === f.relation!.id) more.set(x[far], (more.get(x[far]) ?? 0) + 1);
          const now = await tx.select({ id: rowLinks[far], n: count() }).from(rowLinks).where(eq(rowLinks.relation, f.relation!.id)).groupBy(rowLinks[far]);
          for (const x of now) if (more.has(x.id)) more.set(x.id, more.get(x.id)! + x.n);
          if ([...more.values()].some((n) => n > TABLE_LIMITS.linked)) throw new TeamError("invalid", `Nothing was imported. ${f.name}: a row can be linked to ${TABLE_LIMITS.linked.toLocaleString("en-GB")} others at most, and one would have more.`);
        }
        for (let i = 0; i < joined.length; i += 1000) await tx.insert(rowLinks).values(joined.slice(i, i + 1000)).onConflictDoNothing();
        for (const x of new Set(joins.map((j) => j.f.relation!.database))) if (x !== d.id) await tell(tx, s, x);
        return { id: d.id, rows: rows.length };
      });
    },
  };
}
