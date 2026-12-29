import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as tables from "../src/server/db/schema";
import { mentionToken } from "../src/text/index";
import { NAME, type Layout, type SavedConfig, type TableField } from "../src/table";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
const missing = { code: "not_found" };

describe.skipIf(!h)("databases: views, lookups, templates and bulk changes", () => {
  afterAll(() => h?.drop());
  const { team, db, maria, james, lena, other } = h ?? ({} as Setup);
  const dbs = team?.databases;
  const make = async (name: string, fields: Record<string, string>, options: string[] = []) => {
    const { id } = await dbs.create(maria, name);
    const f: Record<string, TableField> = {};
    for (const [n, type] of Object.entries(fields)) f[n] = await dbs.addField(maria, id, { name: n, type, options });
    return { id, f };
  };
  const rowsOf = async (id: string, who = maria) => (await dbs.open(who, id)).rows;
  const names = async (id: string, config: Partial<SavedConfig>) => (await dbs.open(lena, id, { config: { layout: "table", filters: [], ...config } })).rows.map((r) => r.name);

  it("opens a view saved in the old shape unchanged, and doesn't rewrite it", async () => {
    const { id, f } = await make("Old", { Cost: "number", State: "choice", Due: "date" }, ["Open", "Done"]);
    const [open, done] = f.State!.options!;
    for (const [name, n, s] of [["a", 3, open], ["b", 1, open], ["c", 2, done]] as const) await dbs.addRow(maria, id, { name, data: { [f.Cost!.id]: n, [f.State!.id]: s!.id, [f.Due!.id]: "2027-01-01" } });
    const old = { layout: "table" as const, filters: [{ field: f.State!.id, op: "is" as const, value: open!.id }], sort: { field: f.Cost!.id, desc: false } };
    await db.insert(tables.tableViews).values({ id: "viw_old", databaseId: id, name: "Old one", config: old });
    const seen = await dbs.open(lena, id, { viewId: "viw_old" });
    expect(seen.rows.map((r) => r.name)).toEqual(["b", "a"]);
    expect(seen.config).toMatchObject({ filters: old.filters, sorts: [old.sort] });
    expect((await dbs.exportCsv(lena, id, { viewId: "viw_old" })).csv.split("\r\n").slice(1, 3).map((l) => l[0])).toEqual(["b", "a"]);
    expect((await db.select().from(tables.tableViews).where(eq(tables.tableViews.id, "viw_old")))[0]!.config).toEqual(old);

    // The same nested filter and sorts give the same rows in the same order in each layout.
    const config: Partial<SavedConfig> = { filters: [{ any: true, of: [{ field: f.State!.id, op: "is", value: done!.id }, { field: f.Cost!.id, op: "more", value: "1" }] }], sorts: [{ field: f.State!.id, desc: false }, { field: f.Cost!.id, desc: true }] };
    for (const layout of ["table", "board", "calendar", "timeline"] as Layout[]) expect(await names(id, { ...config, layout })).toEqual(["a", "c"]);
    const v = await dbs.saveView(maria, id, { name: "New one", config: { layout: "board", filters: [], ...config } });
    expect((await dbs.open(lena, id, { viewId: v.id })).config).toMatchObject(config);
  });

  it("puts views in order for everyone, and keeps favourites to each person", async () => {
    const { id } = await make("Ordered", {});
    const v = [];
    for (const name of ["A", "B", "C"]) v.push(await dbs.saveView(maria, id, { name, config: { layout: "table", filters: [] } }));
    const order = async () => (await dbs.open(lena, id)).views.map((x) => x.name).join("");
    expect(await order()).toBe("ABC");
    await dbs.moveView(james, id, v[2]!.id, -1);
    expect(await order()).toBe("ACB");
    await dbs.moveView(james, id, v[0]!.id, -1);
    expect(await order()).toBe("ACB");
    expect((await dbs.choices(lena)).find((d) => d.id === id)!.views.map((x) => x.name).join("")).toBe("ACB");
    await expect(dbs.moveView(lena, id, v[0]!.id, 1)).rejects.toThrow();
    await expect(dbs.moveView(other, id, v[0]!.id, 1)).rejects.toMatchObject(missing);

    await team.favourites.set(lena, { kind: "view", id: v[1]!.id }, true);
    await dbs.renameView(maria, id, v[1]!.id, "Best");
    const kept = async (who = lena) => (await team.favourites.list(who)).map((x) => [x.kind, x.title, x.href]);
    expect(await kept()).toEqual([["view", "Best", `/databases/${id}?view=${v[1]!.id}`]]);
    expect(await kept(maria)).toEqual([]);
    await expect(team.favourites.set(other, { kind: "view", id: v[1]!.id }, true)).rejects.toThrow();
    await dbs.remove(maria, id);
    expect(await kept()).toEqual([]);
    await dbs.putBack(maria, "database", id);
    await dbs.removeView(maria, id, v[1]!.id);
    expect(await kept()).toEqual([]);
  });

  it("looks values up through links, as far as each person may see", async () => {
    const parts = await make("Parts", { Price: "number", About: "link" });
    const jobs = await make("Jobs", {});
    const rel = await dbs.addField(maria, jobs.id, { name: "Parts", type: "rows", database: parts.id });
    const price = await dbs.addField(maria, jobs.id, { name: "Prices", type: "lookup", lookup: { via: rel.id, of: parts.f.Price!.id } });
    const about = await dbs.addField(maria, jobs.id, { name: "About", type: "lookup", lookup: { via: rel.id, of: parts.f.About!.id } });
    await expect(dbs.addField(maria, jobs.id, { name: "x", type: "lookup", lookup: { via: rel.id } })).rejects.toThrow("which of their fields");
    await expect(dbs.addField(maria, jobs.id, { name: "x", type: "lookup", lookup: { via: rel.id, of: rel.relation!.field } })).rejects.toThrow("uses linked rows itself");
    const note = await team.notes.create(maria, { title: "Secret supplier", isPrivate: true });
    const bolt = await dbs.addRow(maria, parts.id, { name: "Bolt", data: { [parts.f.Price!.id]: 5, [parts.f.About!.id]: `note:${note.id}` } });
    const nut = await dbs.addRow(maria, parts.id, { name: "Nut", data: { [parts.f.Price!.id]: 2 } });
    const job = await dbs.addRow(maria, jobs.id, { name: "Shed" });
    for (const p of [bolt, nut]) await dbs.point(maria, jobs.id, job.id, rel.id, `row:${p.id}`, true);

    const hers = await dbs.row(maria, jobs.id, job.id);
    expect(hers.row.data).toMatchObject({ [price.id]: ["5", "2"], [about.id]: [`note:${note.id}`] });
    expect(hers.refs[`note:${note.id}`]?.title).toBe("Secret supplier");
    for (const seen of [await dbs.row(james, jobs.id, job.id), await dbs.open(james, jobs.id), await dbs.exportCsv(james, jobs.id), await dbs.facts(james, [job.id], { kind: "x", id: "x" })]) expect(JSON.stringify(seen)).not.toContain("Secret");
    expect((await dbs.exportCsv(maria, jobs.id)).csv).toContain("Secret supplier");
    expect((await dbs.facts(maria, [job.id], { kind: "x", id: "x" }))[0]!.facts).toContainEqual({ name: "Prices", value: "5, 2" });
    expect(await names(jobs.id, { filters: [{ field: price.id, op: "less", value: "3" }] })).toEqual(["Shed"]);
    // What's in the trash isn't linked, so nothing of it is shown.
    await dbs.removeRow(maria, parts.id, bolt.id);
    expect((await dbs.row(maria, jobs.id, job.id)).row.data[price.id]).toEqual(["2"]);
    await expect(dbs.setCell(maria, jobs.id, job.id, price.id, ["9"])).rejects.toThrow("worked out");
    await dbs.removeField(maria, parts.id, parts.f.Price!.id);
    expect((await dbs.open(maria, jobs.id)).database.fields.find((x) => x.id === price.id)!.broken).toContain("deleted");
  });

  it("knows who added and last changed a row, and never gives a number twice", async () => {
    const { id, f } = await make("Known", { No: "serial", Added: "created", By: "creator", Changed: "edited", Last: "editor", Text: "text", Pay: "number" });
    const a = await dbs.addRow(maria, id, { name: "a" });
    const b = await dbs.addRow(james, id, { name: "b" });
    await dbs.setCell(james, id, a.id, f.Text!.id, "hi");
    let [x, y] = await rowsOf(id);
    expect(x!.data).toMatchObject({ [f.No!.id]: 1, [f.By!.id]: maria.user.id, [f.Last!.id]: james.user.id });
    expect(y!.data).toMatchObject({ [f.No!.id]: 2, [f.By!.id]: james.user.id, [f.Last!.id]: james.user.id });
    // Changing how the database is kept isn't changing its rows.
    await dbs.changeType(maria, id, f.Text!.id, "choice");
    [x, y] = await rowsOf(id);
    expect(x!.data[f.Last!.id]).toBe(james.user.id);
    await dbs.removeRow(james, id, b.id);
    await dbs.erase(james, "row", b.id);
    await dbs.addRow(maria, id, { name: "c" });
    expect((await rowsOf(id)).map((r) => r.data[f.No!.id])).toEqual([1, 3]);
    await expect(dbs.changeType(maria, id, f.No!.id, "text")).rejects.toThrow("worked out");
  });

  it("keeps a field's description and how its numbers show", async () => {
    const { id } = await make("Described", {});
    const n = await dbs.addField(maria, id, { name: "Fee", type: "number", description: " What we charge ", format: "GBP" });
    expect(n).toMatchObject({ description: "What we charge", format: "GBP" });
    await expect(dbs.addField(maria, id, { name: "x", type: "number", format: "XXX" })).rejects.toThrow("how its numbers");
    await dbs.addRow(maria, id, { name: "a", data: { [n.id]: "£1,234.567" } });
    expect((await rowsOf(id))[0]!.data[n.id]).toBe(1234.567);
    expect((await dbs.exportCsv(maria, id)).csv).toContain("1234.567");
    await dbs.updateField(maria, id, n.id, { name: "Our fee" });
    await dbs.changeType(maria, id, n.id, "text");
    const [f] = (await dbs.open(maria, id)).database.fields;
    expect(f).toMatchObject({ name: "Our fee", type: "text", description: "What we charge" });
    expect((await rowsOf(id))[0]!.data[n.id]).toBe("1234.567");
    await dbs.updateField(maria, id, n.id, { name: "Our fee", description: "" });
    expect((await dbs.open(maria, id)).database.fields[0]).not.toHaveProperty("description");
  });

  it("starts rows from templates, which keep fitting the fields", async () => {
    const { id, f } = await make("Templated", { State: "choice", Cost: "number", Who: "person" }, ["Open", "Done"]);
    const [open] = f.State!.options!;
    const base = await dbs.addRow(maria, id, { name: "Visit", data: { [f.State!.id]: open!.id, [f.Cost!.id]: 10, [f.Who!.id]: james.user.id } });
    const t = await dbs.saveTemplate(maria, id, base.id, { name: "Site visit" });
    await expect(dbs.saveTemplate(maria, id, base.id, { name: "site VISIT" })).rejects.toThrow("already a template");
    await expect(dbs.saveTemplate(lena, id, base.id, { name: "x" })).rejects.toThrow();
    const made = await dbs.addRow(maria, id, { name: "", templateId: t.id, data: { [f.Cost!.id]: 20 } });
    expect(made).toMatchObject({ name: "Visit", data: { [f.State!.id]: open!.id, [f.Cost!.id]: 20, [f.Who!.id]: james.user.id } });
    expect((await team.inbox.list(james)).filter((n) => n.about.id === made.id)).toHaveLength(1);

    await dbs.setCell(maria, id, base.id, f.State!.id, null);
    await dbs.setCell(maria, id, made.id, f.State!.id, null);
    await expect(dbs.updateField(maria, id, f.State!.id, { name: "State", options: f.State!.options!.slice(1) })).rejects.toThrow("template “Site visit”");
    await dbs.changeType(maria, id, f.Cost!.id, "text");
    await dbs.removeField(maria, id, f.Who!.id);
    expect((await dbs.open(maria, id)).database.templates).toEqual([{ ...t, data: { [f.State!.id]: open!.id, [f.Cost!.id]: "10" } }]);
    await dbs.saveTemplate(maria, id, base.id, { name: "", templateId: t.id });
    expect((await dbs.open(maria, id)).database.templates).toEqual([{ ...t, data: { [f.Cost!.id]: "10" } }]);
    await dbs.removeTemplate(maria, id, t.id);
    await expect(dbs.addRow(maria, id, { name: "x", templateId: t.id })).rejects.toMatchObject(missing);
  });

  it("keeps what a template can't say in a new kind, as it does for rows", async () => {
    const { id, f } = await make("Lossy", { V: "text" });
    const r = await dbs.addRow(maria, id, { name: "a", data: { [f.V!.id]: "about ten" } });
    await dbs.saveTemplate(maria, id, r.id, { name: "T" });
    await dbs.removeRow(maria, id, r.id);
    await dbs.erase(maria, "row", r.id);
    const asked = await dbs.changeType(maria, id, f.V!.id, "number");
    if (asked.changed) throw new Error("It should have asked.");
    await dbs.changeType(maria, id, f.V!.id, "number", asked.confirm);
    const { fields, templates } = (await dbs.open(maria, id)).database;
    expect(templates[0]!.data).toEqual({ [fields.find((x) => x.name === "V (before)")!.id]: "about ten" });
  });

  it("copies rows with their links, and tells nobody they were mentioned again", async () => {
    const parts = await make("P", {});
    const { id, f } = await make("Copied", { Text: "text" });
    const rel = await dbs.addField(maria, id, { name: "Parts", type: "rows", database: parts.id });
    const part = await dbs.addRow(maria, parts.id, { name: "Bolt" });
    const r = await dbs.addRow(maria, id, { name: "One", data: { [f.Text!.id]: `Ask ${mentionToken({ label: "James", kind: "user", id: james.user.id })}` } });
    await dbs.point(maria, id, r.id, rel.id, `row:${part.id}`, true);
    const before = await team.inbox.unread(james);
    const [copy] = await dbs.duplicate(maria, id, [r.id]);
    expect(copy!.name).toBe("One (copy)");
    expect((await dbs.row(lena, id, copy!.id)).row.data).toEqual((await dbs.row(lena, id, r.id)).row.data);
    expect((await dbs.row(lena, parts.id, part.id)).row.data[rel.relation!.field]).toEqual([`row:${r.id}`, `row:${copy!.id}`]);
    expect(await team.inbox.unread(james)).toBe(before);
    await expect(dbs.duplicate(lena, id, [r.id])).rejects.toThrow();
    await expect(dbs.duplicate(maria, parts.id, [r.id])).rejects.toMatchObject(missing);
  });

  it("copies rows linked to each other in one database without linking the copies", async () => {
    const { id } = await make("Family", {});
    const rel = await dbs.addField(maria, id, { name: "Children", type: "rows", database: id, pairName: "Parents" });
    const [a, b] = [await dbs.addRow(maria, id, { name: "A" }), await dbs.addRow(maria, id, { name: "B" })];
    await dbs.point(maria, id, a.id, rel.id, `row:${b.id}`, true);
    const [a2, b2] = await dbs.duplicate(james, id, [a.id, b.id]);
    const by = new Map((await rowsOf(id)).map((r) => [r.id, r]));
    const linked = (x: string, f: string) => by.get(x)!.data[f] ?? [];
    expect(linked(a.id, rel.id)).toEqual([`row:${b.id}`, `row:${b2!.id}`]);
    expect(linked(a2!.id, rel.id)).toEqual([`row:${b.id}`]);
    expect(linked(b2!.id, rel.relation!.field)).toEqual([`row:${a.id}`]);
    // What they're linked to changed as well.
    expect((await h.pool.query("select updated_by from team_rows where id = $1", [a.id])).rows[0].updated_by).toBe(james.user.id);
  });

  it("tells people about rows pasted for them, once", async () => {
    const { id, f } = await make("Given", { Who: "person" });
    const james2 = james.user.name;
    await dbs.paste(maria, id, { rowIds: [], fieldIds: [NAME, f.Who!.id], cells: [["x", james2], ["y", james2]] });
    const ids = (await rowsOf(id)).map((r) => r.id);
    expect((await team.inbox.list(james)).filter((n) => ids.includes(n.about.id))).toHaveLength(1);
  });

  it("pastes a block of cells, all or nothing", async () => {
    const { id, f } = await make("Pasted", { Cost: "number", State: "choice", No: "serial", Due: "date" }, ["Open"]);
    const ids = [(await dbs.addRow(maria, id, { name: "a" })).id, (await dbs.addRow(maria, id, { name: "b" })).id];
    const fieldIds = [NAME, f.Cost!.id, f.State!.id, f.No!.id, f.Due!.id];
    const cells = [["A", "1", "open", "9", "2027-01-01"], ["B", "", "New", "9", ""], ["C", "3", "", "9"]];
    const done = await dbs.paste(maria, id, { rowIds: ids, fieldIds, cells });
    expect(done).toEqual({ changed: 6, added: 1, skipped: ["No"] });
    const { rows, database } = await dbs.open(maria, id);
    const state = database.fields.find((x) => x.id === f.State!.id)!;
    expect(state.options!.map((o) => o.name)).toEqual(["Open", "New"]);
    expect(rows.map((r) => [r.name, r.data[f.Cost!.id], state.options!.find((o) => o.id === r.data[state.id])?.name, r.data[f.No!.id]])).toEqual([["A", 1, "Open", 1], ["B", undefined, "New", 2], ["C", 3, undefined, 3]]);
    await expect(dbs.paste(maria, id, { rowIds: ids, fieldIds: [f.Cost!.id, f.State!.id], cells: [["5", "Newer"], ["ten", ""]] })).rejects.toThrow("Nothing was pasted. Line 2, Cost: “ten” isn't a number.");
    expect(await rowsOf(id)).toEqual(rows);
    await expect(dbs.paste(maria, id, { rowIds: ids, fieldIds: [f.Due!.id], cells: [["2027-01-01", "x"]] })).rejects.toThrow("more columns");
    await expect(dbs.paste(lena, id, { rowIds: ids, fieldIds, cells })).rejects.toThrow();
    await expect(dbs.paste(other, id, { rowIds: ids, fieldIds, cells })).rejects.toMatchObject(missing);
  });

  it("fills one value into many rows, telling whoever got them once", async () => {
    const { id, f } = await make("Filled", { Who: "person", No: "serial" });
    const ids: string[] = [];
    for (const name of ["a", "b", "c", "d"]) ids.push((await dbs.addRow(maria, id, { name })).id);
    await dbs.setCell(maria, id, ids[0]!, f.Who!.id, james.user.id);
    const mine = async () => (await team.inbox.list(james)).filter((n) => ids.includes(n.about.id));
    const before = (await mine()).length;
    expect(await dbs.fill(maria, id, f.Who!.id, ids[0]!, ids.slice(0, 3))).toBe(2);
    expect((await rowsOf(id)).map((r) => r.data[f.Who!.id])).toEqual([james.user.id, james.user.id, james.user.id, undefined]);
    expect(await mine()).toHaveLength(before + 1);
    expect((await dbs.row(maria, id, ids[1]!)).history.map((x) => x.type)).toContain("change");
    await expect(dbs.fill(maria, id, f.No!.id, ids[0]!, ids)).rejects.toThrow("can't be filled in");
    await expect(dbs.fill(lena, id, f.Who!.id, ids[0]!, ids)).rejects.toThrow();
  });
});
