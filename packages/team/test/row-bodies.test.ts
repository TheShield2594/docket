import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { mentionToken } from "../src/text/index";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
afterAll(() => h?.drop());

describe.skipIf(!h)("what's written in a row", () => {
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const dbs = team?.databases;
  const missing = { code: "not_found" };
  /** Someone's open page: what they have, and a way to type at the end. */
  async function page(s: typeof maria, rowId: string) {
    const doc = new Y.Doc();
    let seq = 0;
    const pull = async () => {
      const got = await dbs.body.pull(s, rowId, seq);
      if (got.update) Y.applyUpdate(doc, got.update);
      seq = got.seq;
      return doc.getText("body").toString();
    };
    await pull();
    return {
      pull,
      async type(text: string) {
        const before = Y.encodeStateVector(doc);
        doc.getText("body").insert(doc.getText("body").length, text);
        return dbs.body.push(s, rowId, Y.encodeStateAsUpdate(doc, before));
      },
    };
  }

  it("is nothing until someone writes, and then merges what people write at once", async () => {
    const d = await dbs.create(maria, "Projects");
    const row = await dbs.addRow(maria, d.id, { name: "Bridge" });
    expect(await dbs.body.pull(lena, row.id, 0)).toEqual({ seq: 0, update: null });
    expect((await dbs.open(maria, d.id)).rows[0]).toEqual({ id: row.id, name: "Bridge", data: {}, written: false });
    const [m, j] = [await page(maria, row.id), await page(james, row.id)];
    await Promise.all([m.type("## Plan\n"), j.type("Steel first.\n")]);
    const text = await m.pull();
    expect(await j.pull()).toBe(text);
    expect(text).toContain("## Plan");
    expect(text).toContain("Steel first.");
    expect(await dbs.row(lena, d.id, row.id)).toMatchObject({ text, row: { updatedBy: expect.any(String) } });
    expect((await dbs.open(maria, d.id)).rows[0]!.written).toBe(true);
  });

  it("keeps everything when there have been many edits", async () => {
    const d = await dbs.create(maria, "Long");
    const row = await dbs.addRow(maria, d.id, { name: "x" });
    const m = await page(maria, row.id);
    for (let i = 0; i < 105; i++) await m.type(`${i} `);
    expect(await (await page(james, row.id)).pull()).toBe(Array.from({ length: 105 }, (_, i) => `${i} `).join(""));
    const { rows } = await h.pool.query("select count(*)::int as n from team_row_updates where row_id = $1", [row.id]);
    expect(rows[0].n).toBeLessThan(10);
  });

  it("can be read by viewers and changed by editors, in this workspace only", async () => {
    const d = await dbs.create(maria, "Access");
    const row = await dbs.addRow(maria, d.id, { name: "x" });
    await (await page(maria, row.id)).type("hello");
    expect(await (await page(lena, row.id)).pull()).toBe("hello");
    await expect((await page(lena, row.id)).type("no")).rejects.toThrow(/access/);
    for (const run of [() => dbs.body.pull(other, row.id, 0), () => dbs.body.push(other, row.id, new Uint8Array([0, 0])), () => dbs.body.presence(other, row.id, "x")]) await expect(run()).rejects.toMatchObject(missing);
    await expect(dbs.body.push(maria, row.id, new Uint8Array([9, 9, 9]))).rejects.toThrow("couldn't be read");
    await dbs.removeRow(maria, d.id, row.id);
    await expect(dbs.body.pull(maria, row.id, 0)).rejects.toMatchObject(missing);
    await team.trash.putBack(maria, "row", row.id);
    expect(await (await page(maria, row.id)).pull()).toBe("hello");
  });

  it("links and mentions like a note, and keeps the row's own links", async () => {
    const d = await dbs.create(maria, "Linked");
    const link = await dbs.addField(maria, d.id, { name: "See", type: "link" });
    const [one, two] = [await team.notes.create(maria, { title: "In a cell" }), await team.notes.create(maria, { title: "In the text" })];
    const row = await dbs.addRow(maria, d.id, { name: "Tower", data: { [link.id]: `note:${one.id}` } });
    const m = await page(maria, row.id);
    await m.type(`Ask ${mentionToken({ label: "James", kind: "user", id: james.user.id })} about ${mentionToken({ label: "In the text", kind: "note", id: two.id })} soon`);
    expect((await dbs.row(maria, d.id, row.id)).linked.map((l) => l.title).sort()).toEqual(["In a cell", "In the text"]);
    expect((await team.notes.get(james, two.id)).backlinks).toMatchObject([{ kind: "row", title: "Tower", excerpt: expect.stringContaining("soon") }]);
    expect((await team.inbox.list(james)).filter((n) => n.about.id === row.id)).toHaveLength(1);
    // Changing a cell leaves the text's links, and typing on tells nobody twice.
    await dbs.setCell(maria, d.id, row.id, link.id, null);
    await m.type(" please");
    expect((await dbs.row(maria, d.id, row.id)).linked.map((l) => l.title)).toEqual(["In the text"]);
    expect((await team.inbox.list(james)).filter((n) => n.about.id === row.id)).toHaveLength(1);
  });

  it("says what's around a mention far into a long text, and only to those who may read it", async () => {
    const d = await dbs.create(james, "Long and private");
    const note = await team.notes.create(maria, { title: "Far down" });
    const row = await dbs.addRow(james, d.id, { name: "Tome" });
    await (await page(james, row.id)).type(`Not this: [x](note:${note.id}). ${"filler é ".repeat(3000)}Read ${mentionToken({ label: "Far down", kind: "note", id: note.id })} first. ${"more ".repeat(3000)}`);
    const seen = async (s: typeof maria) => (await team.notes.get(s, note.id)).backlinks;
    expect(await seen(maria)).toMatchObject([{ title: "Tome", excerpt: expect.stringMatching(/Read .*Far down.* first/) }]);
    await dbs.setPrivate(james, d.id, true);
    expect(await seen(maria)).toEqual([]);
    expect(await seen(james)).toHaveLength(1);
  });

  it("is found by search, by those who can see the row", async () => {
    const open = await dbs.create(maria, "Findable");
    const shut = await dbs.create(maria, "Unfindable", true);
    const [a, b] = [await dbs.addRow(maria, open.id, { name: "Open one" }), await dbs.addRow(maria, shut.id, { name: "Shut one" })];
    for (const r of [a, b]) await (await page(maria, r.id)).type("the word is wombat");
    expect((await team.search(maria, "WOMBAT")).map((r) => r.title).sort()).toEqual(["Open one", "Shut one"]);
    expect((await team.search(james, "wombat")).map((r) => r.title)).toEqual(["Open one"]);
    expect(await team.search(other, "wombat")).toEqual([]);
    await expect(dbs.body.pull(james, b.id, 0)).rejects.toMatchObject(missing);
    await expect(dbs.body.push(james, b.id, new Uint8Array([0, 0]))).rejects.toMatchObject(missing);
    // It goes with the database.
    await dbs.setPrivate(maria, open.id, true);
    expect(await team.search(james, "wombat")).toEqual([]);
    await expect(dbs.body.pull(james, a.id, 0)).rejects.toMatchObject(missing);
  });

  it("comes along when a row is copied, and goes when it's deleted for good", async () => {
    const d = await dbs.create(maria, "Copies");
    const [row, empty] = [await dbs.addRow(maria, d.id, { name: "First" }), await dbs.addRow(maria, d.id, { name: "Empty" })];
    await (await page(maria, row.id)).type("words");
    const made = await dbs.duplicate(james, d.id, [row.id, empty.id]);
    const copy = await page(james, made[0]!.id);
    await copy.type(" and more");
    expect(await copy.pull()).toBe("words and more");
    expect(await (await page(maria, row.id)).pull()).toBe("words");
    expect((await dbs.open(maria, d.id)).rows.map((r) => r.written)).toEqual([true, false, true, false]);
    expect((await dbs.written(lena, d.id)).map((r) => r.text)).toEqual(["words", "words and more"]);
    await dbs.removeRow(maria, d.id, row.id);
    await team.trash.erase(maria, "row", row.id);
    expect((await h.pool.query("select 1 from team_row_bodies where row_id = $1 union all select 1 from team_row_updates where row_id = $1", [row.id])).rowCount).toBe(0);
  });
});

describe.skipIf(!h)("a table in groups", () => {
  it("counts and totals each group, whatever is folded away or on another page", async () => {
    const { team, maria } = h;
    const dbs = team.databases;
    const d = await dbs.create(maria, "Orders");
    const state = await dbs.addField(maria, d.id, { name: "State", type: "choice", options: ["Open", "Done", "Late"] });
    const cost = await dbs.addField(maria, d.id, { name: "Cost", type: "number", format: "GBP" });
    const time = await dbs.addField(maria, d.id, { name: "Time", type: "duration" });
    const [o, done] = state.options!;
    await dbs.importCsv(maria, { id: d.id, bytes: new TextEncoder().encode(["Name,State,Cost,Time", ...Array.from({ length: 150 }, (_, i) => `r${i},${i < 120 ? "Open" : i < 140 ? "Done" : ""},${i < 120 ? 2 : 0.5},30m`)].join("\n")) });
    const group = { field: state.id, totals: { [cost.id]: "sum", [time.id]: "average" } } as const;
    const open = (x: object = {}, page = 1) => dbs.open(maria, d.id, { page, config: { layout: "table", filters: [], group: { ...group, ...x } } });
    const one = await open();
    expect(one).toMatchObject({ total: 150, pages: 2 });
    expect(one.groups!.map((g) => [g.label, g.count, g.rowIds.length, g.totals.map((t) => t.text).join(" ")])).toEqual([["Open", 120, 100, "£240.00 30m"]]);
    const two = await open({}, 2);
    expect(two.groups!.map((g) => [g.label, g.count, g.rowIds.length, g.more])).toEqual([["Open", 120, 20, true], ["Done", 20, 20, false], ["Late", 0, 0, false], ["No value", 10, 10, false]]);
    expect(two.groups![1]!.totals[0]!.text).toBe("£10.00");
    expect(two.groups![2]!.totals[0]!.text).toBe("");
    const shut = await open({ closed: [o!.id], hideEmpty: true });
    expect(shut.pages).toBe(1);
    expect(shut.groups!.map((g) => [g.label, g.count, g.closed, g.rowIds.length])).toEqual([["Open", 120, true, 0], ["Done", 20, false, 20], ["No value", 10, false, 10]]);
    // With a filter and sorting, like any other table, and kept in a saved view.
    const v = await dbs.saveView(maria, d.id, { name: "By state", config: { layout: "table", filters: [{ field: state.id, op: "is", value: done!.id }], sorts: [{ field: "name", desc: true }], group: { ...group, hideEmpty: true }, columns: [{ id: cost.id }, { id: time.id, hidden: true }] } });
    const saved = await dbs.open(maria, d.id, { viewId: v.id });
    expect(saved.groups!.map((g) => g.label)).toEqual(["Done"]);
    expect(saved.rows[0]!.name).toBe("r139");
    expect(saved.config.columns).toEqual([{ id: cost.id }, { id: time.id, hidden: true }]);
    // Another view is as it was.
    expect((await dbs.open(maria, d.id)).config).toEqual({ layout: "table", filters: [], sorts: [], groupBy: state.id });
    expect((await dbs.open(maria, d.id)).groups).toBeNull();
  });
});
