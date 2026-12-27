/**
 * Databases: tables a team makes for itself. Everyone in the workspace sees
 * them, and editors change them, fields included. A link in a cell shows only
 * to people who may see what it points at.
 *
 * Changing a field's type rewrites every value. Whatever the new type can't say
 * exactly is kept in a text field beside it, so nothing is lost.
 */
import { createHash } from "node:crypto";
import type { Session } from "@platform/auth";
import { csvText, newId, parseCsv, toCsv } from "@platform/core";
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, isNull, lt, max, sql } from "drizzle-orm";
import type { PgColumn } from "drizzle-orm/pg-core";
import { kindLabel, type EntityRef } from "../model";
import { canGroup, cleanView, daysIn, display, each, FIELD_TYPES, fromText, hasOptions, inList, isDated, isDay, matches, NAME, PLAIN_VIEW, pointer, sameValue, sorted, TABLE_LIMITS, toText, type CellValue, type FieldType, type Reader, type RowData, type TableField, type ViewConfig, type Words } from "../table";
import { findMentions, mentionToken, plainText } from "../text/index";
import { DAY } from "../time";
import type { Comments } from "./comments";
import { like, optional, required, TeamError, type Core, type Pointer, type Tx } from "./core";
import { databases, tableRows, tableViews, type DatabaseRow, type TableRow, type TableViewRow } from "./db/schema";
import type { Trashed } from "./trash";

export interface DatabaseItem extends DatabaseRow {
  count: number;
}
export interface RowView {
  id: string;
  name: string;
  data: RowData;
}
type Row = Pick<TableRow, "id" | "name" | "data">;

/** Things everyone in the workspace can see, so their names can go in shared text. */
const OPEN_KINDS = ["task", "contact", "company", "event", "database", "row"];

export function createDatabases(core: Core, comments: Comments) {
  const { db } = core;
  const notFound = () => new TeamError("not_found", "That database doesn't exist, or it's in another workspace.");
  const noRow = () => new TeamError("not_found", "That row doesn't exist, or it was deleted.");
  /** Databases here that aren't in the trash. */
  const ours = (s: Session) => and(eq(databases.workspaceId, s.workspaceId), isNull(databases.deletedAt));
  /** The same for rows, joined with their databases. */
  const ourRows = (s: Session) => and(ours(s), isNull(tableRows.deletedAt));
  const mine = (s: Session, id: string) => and(eq(databases.id, id), ours(s));
  const liveRow = (id: string, rowId: string) => and(eq(tableRows.id, rowId), eq(tableRows.databaseId, id), isNull(tableRows.deletedAt));
  const titled = (name: string) => name || "Untitled";
  const rowRef = (r: { id: string; name: string; databaseId: string; database: string }): EntityRef => ({ kind: "row", id: r.id, title: titled(r.name), detail: r.database, href: `/databases/${r.databaseId}/${r.id}` });
  const findRows = (tx: Tx) => tx.select({ id: tableRows.id, name: tableRows.name, databaseId: tableRows.databaseId, database: databases.name }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId));

  core.register({
    kind: "database",
    resolve: async (tx, s, ids) => (await tx.select().from(databases).where(and(ours(s), inArray(databases.id, ids)))).map((d) => ({ kind: "database", id: d.id, title: d.name, href: `/databases/${d.id}` })),
    search: async (s, q, limit) => (await db.select().from(databases).where(and(ours(s), ilike(databases.name, like(q)))).orderBy(asc(databases.name)).limit(limit)).map((d) => ({ kind: "database", id: d.id, title: d.name, href: `/databases/${d.id}` })),
  });
  core.register({
    kind: "row",
    resolve: async (tx, s, ids) => (await findRows(tx).where(and(ourRows(s), inArray(tableRows.id, ids)))).map(rowRef),
    search: async (s, q, limit) => (await findRows(db).where(and(ourRows(s), ilike(tableRows.search, like(q)))).orderBy(desc(tableRows.updatedAt)).limit(limit)).map(rowRef),
    async read(tx, s, id) {
      const [r] = await tx.select({ row: tableRows, d: databases }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), eq(tableRows.id, id)));
      if (!r) return null;
      // Not what it links to by name: that may be more private than the row is.
      const words = { person: (x: string) => core.nameOf(s, x) ?? "", link: (x: string) => `link to ${kindLabel(pointer(x).kind)}` };
      return { text: [`${titled(r.row.name)}, a row in ${r.d.name}`, ...r.d.fields.flatMap((f) => (r.row.data[f.id] === undefined ? [] : [`${f.name}: ${display(r.row.data[f.id], f, words)}`]))].join("\n") };
    },
  });

  /** The database, held so its fields and rows can't change underneath. */
  async function hold(tx: Tx, s: Session, id: string): Promise<DatabaseRow> {
    const [d] = await tx.select().from(databases).where(mine(s, id)).for("update");
    if (!d) throw notFound();
    return d;
  }
  /** Every row, those in the trash included, so what's in them keeps fitting the fields. */
  const rowsOf = (tx: Tx, id: string) => tx.select().from(tableRows).where(eq(tableRows.databaseId, id)).orderBy(asc(tableRows.number));
  const fieldOf = (d: DatabaseRow, id: string): TableField => {
    const f = d.fields.find((x) => x.id === id);
    if (!f) throw new TeamError("not_found", "That field doesn't exist any more.");
    return f;
  };
  const person = (s: Session) => (id: string) => core.nameOf(s, id) ?? "";
  const searchText = (name: string, data: RowData, fields: TableField[]) => [name, ...fields.flatMap((f) => (data[f.id] !== undefined && ["text", "number", "date", "choice", "choices"].includes(f.type) ? [display(data[f.id], f, { person: () => "", link: () => "" })] : []))].join("\n");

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
    // From a page opened before the field became another kind.
    if (Array.isArray(v) !== (f.type === "choices")) throw bad("this field has changed. Reload the page and try again.");
    switch (f.type) {
      case "text":
        return optional(String(v), f.name, TABLE_LIMITS.text) || null;
      case "number": {
        const n = typeof v === "number" ? v : (fromText(String(v), "number", { people: [], option: () => undefined }) as number | null | undefined);
        if (n === undefined || (n !== null && !Number.isFinite(n))) throw bad("that isn't a number.");
        return n;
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
    }
  }

  /** Links and mentions from a whole row. */
  async function record(tx: Tx, s: Session, fields: TableField[], r: Row, quiet = false): Promise<string[]> {
    const texts = fields.flatMap((f) => (f.type === "text" && r.data[f.id] !== undefined ? [String(r.data[f.id])] : []));
    const links = fields.flatMap((f) => (f.type === "link" && r.data[f.id] !== undefined ? [mentionToken({ label: "a link", ...pointer(String(r.data[f.id])) })] : []));
    return core.recordText(tx, s, { kind: "row", id: r.id }, [titled(r.name), ...texts, ...links].join("\n"), undefined, quiet);
  }
  const pointsAt = (v: CellValue | undefined, f: TableField) => v !== undefined && (f.type === "link" || (f.type === "text" && findMentions(String(v)).length > 0));

  async function save(tx: Tx, rows: Row[], fields: TableField[]): Promise<void> {
    for (let i = 0; i < rows.length; i += 500) {
      const some = JSON.stringify(rows.slice(i, i + 500).map((r) => ({ id: r.id, name: r.name, data: r.data, search: searchText(r.name, r.data, fields) })));
      await tx.execute(sql`UPDATE team_rows r SET name = v.name, data = v.data, search = v.search, updated_at = now() FROM jsonb_to_recordset(${some}::jsonb) AS v(id text, name text, data jsonb, search text) WHERE r.id = v.id`);
    }
  }

  /** Everything needed to show rows as one person sees them. */
  async function wordsFor(s: Session, fields: TableField[], rows: Row[]): Promise<{ words: Words; refs: Map<string, EntityRef> }> {
    const links = fields.filter((f) => f.type === "link");
    const refs = await core.resolve(s, rows.flatMap((r) => links.flatMap((f) => (r.data[f.id] === undefined ? [] : [pointer(String(r.data[f.id]))]))));
    return { refs, words: { me: s.user.id, person: person(s), link: (p) => refs.get(p)?.title } };
  }

  /** The rows a view shows, in its order. */
  async function look(s: Session, d: DatabaseRow, config: ViewConfig): Promise<TableRow[]> {
    const rows = (await rowsOf(db, d.id)).filter((r) => !r.deletedAt && matches(r, d.fields, config.filters, s.user.id));
    // By date where that's what places them, for when they're shown or exported as a list.
    const sort = config.sort ?? (isDated(config.layout) ? { field: config.dateBy!, desc: false } : undefined);
    const by = d.fields.filter((f) => f.id === sort?.field);
    return sorted(rows, d.fields, sort, (await wordsFor(s, by, by[0]?.type === "link" ? rows : [])).words);
  }

  /** Deletes rows for good, with their discussions. */
  async function destroyRows(tx: Tx, ids: string[]): Promise<void> {
    if (!ids.length) return;
    await comments.removeEvery(tx, "row", ids);
    await core.forget(tx, "row", ids);
    await tx.delete(tableRows).where(inArray(tableRows.id, ids));
  }
  async function destroy(tx: Tx, id: string): Promise<void> {
    await destroyRows(tx, (await tx.select({ id: tableRows.id }).from(tableRows).where(eq(tableRows.databaseId, id))).map((r) => r.id));
    await core.forget(tx, "database", [id]);
    await tx.delete(databases).where(eq(databases.id, id));
  }
  /** Checks something is in the trash and this person's to deal with. Holds its database, and returns which that is. */
  async function fromTrash(tx: Tx, s: Session, kind: "database" | "row", id: string): Promise<string> {
    const gone = () => new TeamError("not_found", `That ${kind} isn't in the trash any more.`);
    if (kind === "database") {
      const [d] = await tx.select().from(databases).where(and(eq(databases.id, id), eq(databases.workspaceId, s.workspaceId), isNotNull(databases.deletedAt))).for("update");
      if (!d) throw gone();
      if (d.createdBy !== s.user.id) core.allow(s, "admin");
      return d.id;
    }
    const row = async () => (await tx.select({ databaseId: tableRows.databaseId, createdBy: tableRows.createdBy }).from(tableRows).where(and(eq(tableRows.id, id), isNotNull(tableRows.deletedAt))))[0];
    const seen = await row();
    if (!seen) throw gone();
    // Every change to a row holds its database first, so this does too, and looks again once it has it.
    await hold(tx, s, seen.databaseId);
    const r = await row();
    if (!r) throw gone();
    if (r.createdBy !== s.user.id) core.allow(s, "admin");
    return r.databaseId;
  }

  async function changeFields(tx: Tx, s: Session, d: DatabaseRow, fields: TableField[]): Promise<void> {
    await tx.update(databases).set({ fields }).where(eq(databases.id, d.id));
    await core.emit(tx, s, "databases", d.id);
  }

  /** Adds rows after the last one. The database is held. */
  async function insert(tx: Tx, s: Session, d: DatabaseRow, items: { name: string; data: RowData }[]): Promise<TableRow[]> {
    const [now] = await tx.select({ n: count(sql`CASE WHEN ${tableRows.deletedAt} IS NULL THEN 1 END`), last: max(tableRows.number) }).from(tableRows).where(eq(tableRows.databaseId, d.id));
    if (now!.n + items.length > TABLE_LIMITS.rows) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.rows.toLocaleString("en-GB")} rows at most.`);
    const made: TableRow[] = [];
    for (let i = 0; i < items.length; i += 500)
      made.push(
        ...(await tx
          .insert(tableRows)
          .values(items.slice(i, i + 500).map((r, j) => ({ id: newId("row"), databaseId: d.id, number: (now!.last ?? 0) + i + j + 1, name: r.name, data: r.data, search: searchText(r.name, r.data, d.fields), createdBy: s.user.id })))
          .returning()),
      );
    for (const r of made) if (d.fields.some((f) => pointsAt(r.data[f.id], f)) || findMentions(r.name).length) await record(tx, s, d.fields, r);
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
    const [r] = await tx.select().from(tableRows).where(liveRow(d.id, rowId));
    if (!r) throw noRow();
    const about = { kind: "row", id: rowId };
    if (fieldId === NAME) {
      const name = optional(String(value ?? ""), "The name", 200);
      if (name === r.name) return;
      await save(tx, [{ ...r, name }], d.fields);
      await core.log(tx, s, about, "title", { from: titled(r.name), to: titled(name) });
      if (findMentions(name + r.name).length) await record(tx, s, d.fields, { ...r, name });
    } else {
      const f = fieldOf(d, fieldId);
      const old = r.data[fieldId];
      const next = await check(tx, s, f, value, old);
      if (sameValue(next ?? undefined, old)) return;
      const data = { ...r.data };
      if (next === null) delete data[fieldId];
      else data[fieldId] = next;
      await save(tx, [{ ...r, data }], d.fields);
      // History is read by everyone, so a link's title stays out of it.
      const say = f.type === "link" ? (next === null ? null : "a link") : next === null ? null : display(next, f, { person: person(s), link: () => undefined }).slice(0, 200);
      await core.log(tx, s, about, "cell", { from: f.name, to: say });
      const told = pointsAt(old, f) || pointsAt(next ?? undefined, f) ? await record(tx, s, d.fields, { ...r, data }) : [];
      if (f.type === "person" && next && !told.includes(String(next))) await core.notify(tx, s, String(next), "assigned", about, titled(r.name));
    }
  }

  function checkView(d: DatabaseRow, config: ViewConfig): ViewConfig {
    return cleanView({ ...config, filters: config.filters.map((f) => ({ field: f.field, op: f.op, ...(f.value !== undefined ? { value: String(f.value).slice(0, 200) } : {}) })) }, d.fields);
  }

  async function one(s: Session, id: string): Promise<DatabaseRow> {
    const [d] = await db.select().from(databases).where(mine(s, id));
    if (!d) throw notFound();
    return d;
  }

  return {
    async list(session: Session | null): Promise<DatabaseItem[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ d: databases, n: count(tableRows.id) }).from(databases).leftJoin(tableRows, and(eq(tableRows.databaseId, databases.id), isNull(tableRows.deletedAt))).where(ours(s)).groupBy(databases.id).orderBy(asc(databases.name));
      return rows.map((r) => ({ ...r.d, count: r.n }));
    },

    /** Every database with its saved views, to choose from. */
    async choices(session: Session | null): Promise<{ id: string; name: string; views: { id: string; name: string }[] }[]> {
      const s = core.allow(session, "viewer");
      const [all, views] = await Promise.all([
        db.select({ id: databases.id, name: databases.name }).from(databases).where(ours(s)).orderBy(asc(databases.name)),
        db.select({ id: tableViews.id, name: tableViews.name, databaseId: tableViews.databaseId }).from(tableViews).innerJoin(databases, eq(databases.id, tableViews.databaseId)).where(ours(s)).orderBy(asc(tableViews.createdAt), asc(tableViews.id)),
      ]);
      return all.map((d) => ({ ...d, views: views.filter((v) => v.databaseId === d.id).map(({ id, name }) => ({ id, name })) }));
    },

    /**
     * A database seen through a saved view, or through `config` when someone is
     * trying out filters. `page` counts from 1; a board shows everything. A
     * calendar and a timeline show the rows with a day in `span`, or everything
     * without one, and `undated` counts those that have no day at all.
     */
    async open(session: Session | null, id: string, o: { viewId?: string | undefined; config?: ViewConfig | undefined; page?: number | undefined; span?: { from: string; to: string } | undefined } = {}) {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const views = await db.select().from(tableViews).where(eq(tableViews.databaseId, id)).orderBy(asc(tableViews.createdAt), asc(tableViews.id));
      const view = views.find((v) => v.id === o.viewId) ?? null;
      const config = checkView(d, o.config ?? view?.config ?? PLAIN_VIEW);
      const all = await look(s, d, config);
      const whole = config.layout !== "table";
      const pages = whole ? 1 : Math.max(1, Math.ceil(all.length / TABLE_LIMITS.page));
      const page = Math.min(pages, Math.max(1, Math.floor(o.page ?? 1) || 1));
      const { span } = o;
      const inSpan = (r: TableRow) => {
        const days = daysIn(r, config);
        return !!days && days.from <= span!.to && days.to >= span!.from;
      };
      const shown = whole ? (isDated(config.layout) && span ? all.filter(inSpan) : all) : all.slice((page - 1) * TABLE_LIMITS.page, page * TABLE_LIMITS.page);
      const { refs } = await wordsFor(s, d.fields, shown);
      return { database: d, views, view, config, rows: shown.map((r): RowView => ({ id: r.id, name: r.name, data: r.data })), refs: Object.fromEntries(refs), total: all.length, undated: isDated(config.layout) ? all.filter((r) => !daysIn(r, config)).length : 0, page, pages, linked: await core.linked(s, { kind: "database", id }) };
    },

    async create(session: Session | null, name: string): Promise<DatabaseRow> {
      const s = core.allow(session, "editor");
      const [d] = await db.insert(databases).values({ id: newId("dbs"), workspaceId: s.workspaceId, name: required(name, "The name", 80), createdBy: s.user.id }).returning();
      await core.emit(db, s, "databases", d!.id);
      return d!;
    },

    async rename(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const clean = required(name, "The name", 80);
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        await tx.update(databases).set({ name: clean }).where(eq(databases.id, id));
        await core.tellFavourites(tx, s, "database", [id]);
        await core.emit(tx, s, "databases", id);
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
        await core.tellFavourites(tx, s, "database", [id]);
        await core.emit(tx, s, "databases", id);
      });
    },

    /** Databases and single rows in the trash that this person may put back. Rows of a database that's there itself come back with it. */
    async trashed(session: Session | null): Promise<Trashed[]> {
      const s = core.allow(session, "editor");
      const own = (by: PgColumn) => (core.isAdmin(s) ? undefined : eq(by, s.user.id));
      const [all, single] = await Promise.all([
        db.select().from(databases).where(and(eq(databases.workspaceId, s.workspaceId), isNotNull(databases.deletedAt), own(databases.createdBy))).orderBy(desc(databases.deletedAt)).limit(1000),
        db.select({ r: { id: tableRows.id, name: tableRows.name, deletedAt: tableRows.deletedAt, deletedBy: tableRows.deletedBy }, database: databases.name }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ours(s), isNotNull(tableRows.deletedAt), own(tableRows.createdBy))).orderBy(desc(tableRows.deletedAt)).limit(1000),
      ]);
      return [
        ...all.map((d): Trashed => ({ kind: "database", id: d.id, title: d.name, isPrivate: false, deletedAt: d.deletedAt!, deletedByName: core.nameOf(s, d.deletedBy), along: 0 })),
        ...single.map(({ r, database }): Trashed => ({ kind: "row", id: r.id, title: titled(r.name), where: database, isPrivate: false, deletedAt: r.deletedAt!, deletedByName: core.nameOf(s, r.deletedBy), along: 0 })),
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
          await tx.update(tableRows).set(back).where(eq(tableRows.id, id));
        } else {
          await tx.update(databases).set(back).where(eq(databases.id, id));
          await core.tellFavourites(tx, s, "database", [id]);
        }
        await core.emit(tx, s, "databases", at);
      });
    },

    /** Deletes something in the trash for good, with its discussions. */
    async erase(session: Session | null, kind: "database" | "row", id: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await fromTrash(tx, s, kind, id);
        await (kind === "row" ? destroyRows(tx, [id]) : destroy(tx, id));
      });
    },

    /** Deletes for good what went to the trash before this. */
    async sweep(before: Date): Promise<void> {
      await db.transaction(async (tx) => {
        for (const d of await tx.select({ id: databases.id }).from(databases).where(lt(databases.deletedAt, before)).limit(50).for("update", { skipLocked: true })) await destroy(tx, d.id);
        await destroyRows(tx, (await tx.select({ id: tableRows.id }).from(tableRows).where(lt(tableRows.deletedAt, before)).limit(1000).for("update", { skipLocked: true })).map((r) => r.id));
      });
    },

    async addField(session: Session | null, id: string, input: { name: string; type: string; options?: string[] | undefined }): Promise<TableField> {
      const s = core.allow(session, "editor");
      const type = checkType(input.type);
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        room(d.fields.length + 1);
        const f: TableField = { id: newId("fld"), name: fieldName(d.fields, input.name), type, ...(hasOptions({ type }) ? { options: newOptions(input.options ?? []) } : {}) };
        await changeFields(tx, s, d, [...d.fields, f]);
        return f;
      });
    },

    /** Renames a field, and changes its choices: `options` renames them by ID, and leaves out those to remove. */
    async updateField(session: Session | null, id: string, fieldId: string, input: { name: string; options?: { id: string; name: string }[] | undefined; add?: string[] | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const f = fieldOf(d, fieldId);
        const next: TableField = { ...f, name: fieldName(d.fields, input.name, fieldId) };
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
        const rows = (await rowsOf(tx, id)).filter((r) => r.data[fieldId] !== undefined);
        const refs = f.type === "link" ? await core.resolve(s, rows.map((r) => pointer(String(r.data[fieldId]))), tx) : new Map<string, EntityRef>();
        // Everyone will read this text, so it can't give away what only some may see.
        const label = (p: string) => (OPEN_KINDS.includes(pointer(p).kind) && refs.get(p)?.title) || (pointer(p).kind === "user" ? person(s)(pointer(p).id) : pointer(p).kind);
        const next: TableField = { id: fieldId, name: f.name, type };
        // Between one choice and several, the choices stay what they are, with the ones nobody uses.
        const o = optionsFor({ ...next, options: hasOptions(f) && hasOptions(next) ? f.options : [] });
        const reader: Reader = { people: people(s), option: o.option };
        const read = rows.map((r) => {
          const v = r.data[fieldId]!;
          const was = toText(v, f, { person: person(s), label });
          if (hasOptions(f) && hasOptions(next)) return { r, was, value: type === "choices" ? each(v) : each(v).length === 1 ? each(v)[0] : undefined, same: true };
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
        await save(tx, now, fields);
        // What a row points at can change with it. Nobody new is being told anything, though.
        for (const [i, r] of now.entries()) if (pointsAt(plan[i]!.r.data[fieldId], f) || pointsAt(r.data[fieldId], next) || (keep && pointsAt(r.data[keep.id], keep))) await record(tx, s, fields, r, true);
        await changeFields(tx, s, d, fields);
        return { changed: true };
      });
    },

    /** Deletes a field and everything in it. */
    async removeField(session: Session | null, id: string, fieldId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const f = fieldOf(d, fieldId);
        const fields = d.fields.filter((x) => x.id !== fieldId);
        const had = (await rowsOf(tx, id)).filter((r) => r.data[fieldId] !== undefined);
        const now = had.map((r) => ({ ...r, data: Object.fromEntries(Object.entries(r.data).filter(([k]) => k !== fieldId)) }));
        await save(tx, now, fields);
        for (const [i, r] of had.entries()) if (pointsAt(r.data[fieldId], f)) await record(tx, s, fields, now[i]!);
        await changeFields(tx, s, d, fields);
      });
    },

    /** How many rows have something in each field, for asking before deleting one. */
    async filled(session: Session | null, id: string): Promise<Record<string, number>> {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const rows = await rowsOf(db, id);
      return Object.fromEntries(d.fields.map((f) => [f.id, rows.filter((r) => r.data[f.id] !== undefined).length]));
    },

    /** These rows, with what's in them as words. Links to `leaveOut` aren't repeated. */
    async facts(session: Session | null, rowIds: string[], leaveOut: Pointer): Promise<{ id: string; title: string; database: { id: string; name: string }; facts: { name: string; value: string }[] }[]> {
      const s = core.allow(session, "viewer");
      if (!rowIds.length) return [];
      const found = await db.select({ r: tableRows, d: databases }).from(tableRows).innerJoin(databases, eq(databases.id, tableRows.databaseId)).where(and(ourRows(s), inArray(tableRows.id, rowIds))).orderBy(asc(databases.name), desc(tableRows.updatedAt));
      const { words } = await wordsFor(s, [...new Map(found.map((x) => [x.d.id, x.d.fields])).values()].flat(), found.map((x) => x.r));
      return found.map(({ r, d }) => ({
        id: r.id,
        title: titled(r.name),
        database: { id: d.id, name: d.name },
        facts: d.fields.flatMap((f) => (r.data[f.id] === undefined || r.data[f.id] === `${leaveOut.kind}:${leaveOut.id}` ? [] : [{ name: f.name, value: f.type === "text" ? plainText(String(r.data[f.id]), 200) : display(r.data[f.id], f, words) }])),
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
        await tx.insert(tableViews).values({ id: newId("viw"), databaseId: d!.id, name: "Pipeline", config: { layout: "board", filters: [], groupBy: stage.id } });
        await core.emit(tx, s, "databases", d!.id);
        return d!;
      });
    },

    async addRow(session: Session | null, id: string, input: { name: string; data?: Record<string, CellValue | null> | undefined; /** Something the row is about, for the first field that takes links. */ about?: Pointer | undefined }): Promise<TableRow> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        const data: RowData = {};
        const link = input.about && d.fields.find((f) => f.type === "link");
        if (input.about && !link) throw new TeamError("invalid", "That database has no field for links any more.");
        for (const [k, v] of Object.entries({ ...input.data, ...(link ? { [link.id]: `${input.about!.kind}:${input.about!.id}` } : {}) })) {
          const value = await check(tx, s, fieldOf(d, k), v, undefined);
          if (value !== null) data[k] = value;
        }
        const [row] = await insert(tx, s, d, [{ name: optional(input.name, "The name", 200), data }]);
        await core.log(tx, s, { kind: "row", id: row!.id }, "created");
        for (const f of d.fields) if (f.type === "person" && data[f.id]) await core.notify(tx, s, String(data[f.id]), "assigned", { kind: "row", id: row!.id }, titled(row!.name));
        await core.emit(tx, s, "databases", id);
        return row!;
      });
    },

    /** Changes one cell. `fieldId` is `NAME` for the row's name. */
    async setCell(session: Session | null, id: string, rowId: string, fieldId: string, value: CellValue | null): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        await change(tx, s, d, rowId, fieldId, value);
        await core.emit(tx, s, "databases", id);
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
          await change(tx, s, d, rowId, ends[0]!, to < now.from ? now.from : to);
        } else for (const f of [o.dateBy, ...ends]) if (r.data[f] !== undefined) await change(tx, s, d, rowId, f, moved(String(r.data[f])));
        await core.emit(tx, s, "databases", id);
      });
    },

    async row(session: Session | null, id: string, rowId: string) {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const [r] = await db.select().from(tableRows).where(liveRow(id, rowId));
      if (!r) throw noRow();
      const about: Pointer = { kind: "row", id: rowId };
      const [history, linked, { refs }] = await Promise.all([comments.history(s, about), core.linked(s, about), wordsFor(s, d.fields, [r])]);
      return { database: d, row: r, title: titled(r.name), history, linked, refs: Object.fromEntries(refs) };
    },

    async comment(session: Session | null, id: string, rowId: string, body: string) {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const [r] = await db.select().from(tableRows).where(liveRow(id, rowId));
      if (!r) throw noRow();
      return comments.add(s, { kind: "row", id: rowId }, body, [r.createdBy, ...d.fields.flatMap((f) => (f.type === "person" && r.data[f.id] ? [String(r.data[f.id])] : []))], "databases");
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
        await core.emit(tx, s, "databases", id);
      });
    },

    /** Saves how the database is being looked at: over a view, or as a new one. */
    async saveView(session: Session | null, id: string, input: { viewId?: string | undefined; name?: string | undefined; config: ViewConfig }): Promise<TableViewRow> {
      const s = core.allow(session, "editor");
      return db.transaction(async (tx) => {
        const d = await hold(tx, s, id);
        if (isDated(input.config.layout) && !d.fields.some((f) => f.type === "date")) throw new TeamError("invalid", `A ${input.config.layout} needs a date field to place rows by. Add one first.`);
        if (input.config.layout === "board" && !d.fields.some(canGroup)) throw new TeamError("invalid", "A board needs a choice or person field to make its columns from. Add one first.");
        const config = checkView(d, input.config);
        const views = await tx.select().from(tableViews).where(eq(tableViews.databaseId, id));
        let saved: TableViewRow | undefined;
        if (input.viewId) [saved] = await tx.update(tableViews).set({ config, ...(input.name !== undefined ? { name: required(input.name, "The view's name", 80) } : {}) }).where(and(eq(tableViews.id, input.viewId), eq(tableViews.databaseId, id))).returning();
        else {
          if (views.length >= TABLE_LIMITS.views) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.views} views at most.`);
          [saved] = await tx.insert(tableViews).values({ id: newId("viw"), databaseId: id, name: required(input.name ?? "", "The view's name", 80), config }).returning();
        }
        if (!saved) throw new TeamError("not_found", "That view doesn't exist any more.");
        await core.emit(tx, s, "databases", id);
        return saved;
      });
    },

    async removeView(session: Session | null, id: string, viewId: string): Promise<void> {
      const s = core.allow(session, "editor");
      await db.transaction(async (tx) => {
        await hold(tx, s, id);
        await tx.delete(tableViews).where(and(eq(tableViews.id, viewId), eq(tableViews.databaseId, id)));
        await core.emit(tx, s, "databases", id);
      });
    },

    /** The rows a view shows, with every field, as a CSV file. */
    async exportCsv(session: Session | null, id: string, o: { viewId?: string | undefined; config?: ViewConfig | undefined } = {}): Promise<{ name: string; csv: string }> {
      const s = core.allow(session, "viewer");
      const d = await one(s, id);
      const [view] = o.viewId ? await db.select().from(tableViews).where(and(eq(tableViews.id, o.viewId), eq(tableViews.databaseId, id))) : [];
      const rows = await look(s, d, checkView(d, o.config ?? view?.config ?? PLAIN_VIEW));
      const { words } = await wordsFor(s, d.fields, rows);
      const all = people(s);
      const cell = (v: CellValue | undefined, f: TableField): string => {
        if (v === undefined) return "";
        // The ID comes along, so the file can be imported again.
        if (f.type === "link") return `${words.link(String(v)) ?? ""} (${v})`.trim();
        // Two people can share a name.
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
    async importCsv(session: Session | null, input: { id?: string | undefined; name?: string | undefined; bytes: Uint8Array }): Promise<{ id: string; rows: number }> {
      const s = core.allow(session, "editor");
      if (input.bytes.byteLength > TABLE_LIMITS.csv) throw new TeamError("invalid", `That file is too big. CSV files can be up to ${TABLE_LIMITS.csv / 1_000_000} MB.`);
      const table = parseCsv(csvText(input.bytes).replaceAll("\0", ""));
      if (!table) throw new TeamError("invalid", "That doesn't read as a CSV file: a quotation mark is never closed.");
      const [head, ...lines] = table;
      if (!head) throw new TeamError("invalid", "That file is empty.");
      if (lines.length > TABLE_LIMITS.rows) throw new TeamError("invalid", `A database can have ${TABLE_LIMITS.rows.toLocaleString("en-GB")} rows at most. That file has ${lines.length.toLocaleString("en-GB")}.`);
      return db.transaction(async (tx) => {
        const d = input.id ? await hold(tx, s, input.id) : (await tx.insert(databases).values({ id: newId("dbs"), workspaceId: s.workspaceId, name: required((input.name ?? "").replace(/\.csv$/i, "").slice(0, 80), "The name", 80), createdBy: s.user.id }).returning())[0]!;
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
          return { f, i, options: hasOptions(f) ? optionsFor(f) : null };
        });
        room(fields.length);
        const problems: string[] = [];
        const everyone = people(s);
        const links = new Map<string, string>();
        const rows = lines.map((line, n) => {
          const data: RowData = {};
          const say = (what: string) => problems.push(`Row ${n + 2}, ${what}`);
          const name = nameAt >= 0 ? (line[nameAt] ?? "").trim() : "";
          if (name.length > 200) say("Name: longer than 200 characters.");
          if (line.length > headers.length && line.slice(headers.length).some((x) => x.trim())) say("has more cells than there are column names.");
          for (const c of columns) {
            if (!c) continue;
            const text = line[c.i] ?? "";
            const v = fromText(text, c.f.type, { people: everyone, option: (o) => c.options!.option(o) });
            if (v === undefined) say(`${c.f.name}: “${text.trim().slice(0, 40)}” isn't ${{ text: "short enough", number: "a number", date: "a date like 2026-12-31", choice: "a choice that can be added", choices: "a list of choices that can be added", person: "one person here", checkbox: "yes or no", link: "a link from here" }[c.f.type]}.`);
            else if (v !== null) {
              data[c.f.id] = v;
              if (c.f.type === "link") links.set(String(v), `Row ${n + 2}, ${c.f.name}: `);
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
        await insert(tx, s, { ...d, fields }, rows);
        return { id: d.id, rows: rows.length };
      });
    },
  };
}
