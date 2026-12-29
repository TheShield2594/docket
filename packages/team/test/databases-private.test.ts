import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import { createLiveBus } from "../src/server";
import * as tables from "../src/server/db/schema";
import { mentionToken } from "../src/text/index";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
describe.skipIf(!h)("private databases", () => {
  afterAll(() => h?.drop());
  const { team, db, maria, james, lena, other } = h ?? ({} as Setup);
  const dbs = team?.databases;
  const missing = { code: "not_found" };
  const room = (name: string, ...people: (typeof maria)[]) => team.chat.createChannel(maria, { name, isPrivate: true, memberIds: people.map((p) => p.user.id) });
  const fieldsOf = async (who: typeof maria, id: string) => (await dbs.open(who, id)).database.fields;

  it("are open unless they're made private, and only whoever made one can change that", async () => {
    const d = await dbs.create(james, "Open");
    expect(d.isPrivate).toBe(false);
    // Maria is an admin, but it isn't hers.
    await expect(dbs.setPrivate(maria, d.id, true)).rejects.toThrow("Only the person who started a database");
    await dbs.setPrivate(james, d.id, true);
    await expect(dbs.open(maria, d.id)).rejects.toMatchObject(missing);
    await expect(dbs.setPrivate(maria, d.id, false)).rejects.toMatchObject(missing);
    await dbs.setPrivate(james, d.id, false);
    expect((await dbs.open(maria, d.id)).canChange).toBe(true);
  });

  it("are nowhere to be found for anyone else, admins included", async () => {
    const d = await dbs.create(james, "Quokka pay", true);
    const row = await dbs.addRow(james, d.id, { name: "Quokka raise" });
    const v = await dbs.saveView(james, d.id, { name: "Quokka view", config: { layout: "table", filters: [] } });
    const f = await dbs.addField(james, d.id, { name: "About", type: "link" });
    for (const s of [maria, lena, other]) {
      expect((await dbs.list(s)).some((x) => x.id === d.id)).toBe(false);
      expect((await dbs.choices(s)).some((x) => x.id === d.id)).toBe(false);
      expect((await dbs.linkable(s)).some((x) => x.id === d.id)).toBe(false);
      expect(await team.search(s, "quokka")).toEqual([]);
      expect(await dbs.named(s, d.id, "")).toEqual([]);
      expect(await dbs.facts(s, [row.id], { kind: "note", id: "x" })).toEqual([]);
      expect((await team.resolve(s, [{ kind: "database", id: d.id }, { kind: "row", id: row.id }, { kind: "view", id: v.id }])).size).toBe(0);
      for (const run of [() => dbs.open(s, d.id), () => dbs.row(s, d.id, row.id), () => dbs.exportCsv(s, d.id), () => dbs.filled(s, d.id), () => dbs.targets(s, d.id), () => dbs.comment(s, d.id, row.id, "hi"), () => dbs.whereIs(s, row.id), () => dbs.body.pull(s, row.id, 0), () => team.shares.seenBy(s, { kind: "database", id: d.id })]) await expect(run()).rejects.toMatchObject(missing);
      expect(await dbs.written(s, d.id)).toEqual([]);
    }
    for (const run of [() => dbs.rename(maria, d.id, "x"), () => dbs.setCell(maria, d.id, row.id, "name", "x"), () => dbs.addRow(maria, d.id, { name: "x" }), () => dbs.removeRow(maria, d.id, row.id), () => dbs.remove(maria, d.id), () => dbs.removeField(maria, d.id, f.id), () => dbs.saveView(maria, d.id, { name: "x", config: { layout: "table", filters: [] } }), () => dbs.importCsv(maria, { id: d.id, bytes: new TextEncoder().encode("Name\nx") })]) await expect(run()).rejects.toMatchObject(missing);
    expect((await dbs.list(james)).find((x) => x.id === d.id)).toMatchObject({ isPrivate: true, isShared: false, count: 1 });
    expect((await team.search(james, "quokka")).every((r) => r.isPrivate)).toBe(true);
    // Nobody is told of something they can't see.
    const who = await dbs.addField(james, d.id, { name: "Who", type: "person" });
    await dbs.setCell(james, d.id, row.id, who.id, maria.user.id);
    expect((await team.inbox.list(maria)).some((n) => n.about.id === row.id)).toBe(false);
  });

  it("stay their owner's in the trash", async () => {
    const d = await dbs.create(james, "Binned", true);
    const row = await dbs.addRow(james, d.id, { name: "Binned row" });
    await dbs.removeRow(james, d.id, row.id);
    const inTrash = async (s: typeof maria, id: string) => (await team.trash.list(s)).find((x) => x.id === id);
    expect(await inTrash(james, row.id)).toMatchObject({ isPrivate: true });
    expect(await inTrash(maria, row.id)).toBeUndefined();
    await expect(team.trash.putBack(maria, "row", row.id)).rejects.toMatchObject(missing);
    await dbs.remove(james, d.id);
    expect(await inTrash(james, d.id)).toMatchObject({ isPrivate: true });
    expect(await inTrash(maria, d.id)).toBeUndefined();
    await expect(team.trash.putBack(maria, "database", d.id)).rejects.toMatchObject(missing);
    await expect(team.trash.erase(maria, "database", d.id)).rejects.toMatchObject(missing);
    await team.trash.putBack(james, "database", d.id);
    expect((await dbs.open(james, d.id)).database.isPrivate).toBe(true);
  });

  it("can be shared to read with the people in a conversation, for as long as they're in it", async () => {
    const d = await dbs.create(maria, "Budget", true);
    const row = await dbs.addRow(maria, d.id, { name: "Paper" });
    const p = { kind: "database", id: d.id };
    const c = await room("budget", james);
    await team.shares.share(maria, p, c.id);
    expect(await team.shares.seenBy(james, p)).toMatchObject({ everyone: false, mine: false, with: [{ label: "#budget" }] });
    expect(await dbs.open(james, d.id)).toMatchObject({ canChange: false, total: 1 });
    expect((await dbs.list(maria)).find((x) => x.id === d.id)).toMatchObject({ isShared: true });
    expect((await dbs.row(james, d.id, row.id)).title).toBe("Paper");
    for (const run of [() => dbs.setCell(james, d.id, row.id, "name", "x"), () => dbs.addRow(james, d.id, { name: "x" }), () => dbs.setPrivate(james, d.id, false), () => dbs.remove(james, d.id), () => dbs.body.push(james, row.id, new Uint8Array([0, 0]))]) await expect(run()).rejects.toThrow("Only Maria Okonkwo can change it");
    // They can talk about it, and only its owner settles what others said.
    await dbs.comment(james, d.id, row.id, "Too much?");
    await dbs.comment(maria, d.id, row.id, "No.");
    const said = (await dbs.row(james, d.id, row.id)).history.filter((x) => x.type === "comment").map((x) => x.row.id);
    await expect(team.comments.resolve(james, said[1]!, true)).rejects.toThrow("Only Maria Okonkwo");
    await team.comments.resolve(maria, said[0]!, true);
    await expect(dbs.open(lena, d.id)).rejects.toMatchObject(missing);
    await team.chat.leave(james, c.id);
    await expect(dbs.open(james, d.id)).rejects.toMatchObject(missing);
    // Opening it and closing it again doesn't bring the sharing back.
    await team.chat.addMembers(maria, c.id, [james.user.id]);
    await dbs.setPrivate(maria, d.id, false);
    await dbs.setPrivate(maria, d.id, true);
    await expect(dbs.open(james, d.id)).rejects.toMatchObject(missing);
  });

  it("keep their rows out of an open database that shows them, and out of its totals", async () => {
    const open = await dbs.create(maria, "People");
    const pay = await dbs.create(maria, "Secret pay", true);
    const ann = await dbs.addRow(maria, open.id, { name: "Ann" });
    const amount = await dbs.addField(maria, pay.id, { name: "Secret amount", type: "number", format: "GBP" });
    const band = await dbs.addField(maria, pay.id, { name: "Secret band", type: "choice", options: ["Secret high"] });
    const one = await dbs.addRow(maria, pay.id, { name: "Secret one", data: { [amount.id]: 100, [band.id]: band.options![0]!.id } });
    const link = await dbs.addField(maria, open.id, { name: "Pay", type: "rows", database: pay.id });
    await dbs.point(maria, open.id, ann.id, link.id, `row:${one.id}`, true);
    const sum = await dbs.addField(maria, open.id, { name: "Paid", type: "total", total: { via: link.id, of: amount.id, how: "sum" } });
    const many = await dbs.addField(maria, open.id, { name: "How many", type: "total", total: { via: link.id, how: "count" } });
    const bands = await dbs.addField(maria, open.id, { name: "Band", type: "lookup", lookup: { via: link.id, of: band.id } });

    expect((await dbs.open(maria, open.id)).rows[0]!.data).toMatchObject({ [link.id]: [`row:${one.id}`], [sum.id]: 100, [many.id]: 1, [bands.id]: [band.options![0]!.id] });
    for (const s of [james, lena]) {
      const seen = await dbs.open(s, open.id);
      expect(seen.rows[0]!.data).toEqual({ [many.id]: 0 });
      expect(seen.database.fields.find((f) => f.id === link.id)).toMatchObject({ closed: "hidden" });
      const everything = JSON.stringify([seen, await dbs.row(s, open.id, ann.id), await dbs.exportCsv(s, open.id), await dbs.targets(s, open.id), await team.resolve(s, [{ kind: "row", id: ann.id }])]);
      expect(everything).not.toMatch(/secret/i);
      // Nor by filtering or grouping.
      expect((await dbs.open(s, open.id, { config: { layout: "table", filters: [{ field: sum.id, op: "is", value: "100" }] } })).total).toBe(0);
      expect((await dbs.open(s, open.id, { config: { layout: "table", filters: [{ field: link.id, op: "filled" }] } })).total).toBe(0);
      expect(JSON.stringify((await dbs.open(s, open.id, { config: { layout: "table", filters: [], group: { field: link.id } } })).groups)).not.toMatch(/secret|row:/i);
    }
    // Its rows can't be guessed at, and the pair of fields isn't theirs to break.
    await expect(dbs.point(james, open.id, ann.id, link.id, `row:${one.id}`, false)).rejects.toMatchObject(missing);
    await expect(dbs.removeField(james, open.id, link.id)).rejects.toThrow("private database");
    await expect(dbs.addField(james, open.id, { name: "Peek", type: "rows", database: pay.id })).rejects.toThrow("private database");
    expect((await fieldsOf(maria, pay.id)).filter((f) => f.relation)).toHaveLength(1);

    // A copy by someone else isn't linked, as that would change the private row.
    const [copy] = await dbs.duplicate(james, open.id, [ann.id]);
    expect((await dbs.row(maria, open.id, copy!.id)).row.data[link.id]).toBeUndefined();
    const [own] = await dbs.duplicate(maria, open.id, [ann.id]);
    expect((await dbs.row(maria, open.id, own!.id)).row.data[link.id]).toEqual([`row:${one.id}`]);

    // Shared, they can see its rows here too, but not change them.
    const c = await room("pay", james);
    await team.shares.share(maria, { kind: "database", id: pay.id }, c.id);
    const shared = await dbs.open(james, open.id);
    expect(shared.rows.find((r) => r.id === ann.id)!.data[sum.id]).toBe(100);
    expect(shared.database.fields.find((f) => f.id === link.id)).toMatchObject({ closed: "read" });
    await expect(dbs.point(james, open.id, ann.id, link.id, `row:${one.id}`, false)).rejects.toThrow("Only Maria Okonkwo");
  });

  it("aren't named in what others can read", async () => {
    const open = await dbs.create(maria, "Public list");
    const shut = await dbs.create(maria, "Hidden plan", true);
    const here = await dbs.addRow(maria, open.id, { name: "Open row" });
    const there = await dbs.addRow(maria, shut.id, { name: "Hidden row" });
    // The other half of the pair goes in the open one, where the name would show.
    const f = await dbs.addField(maria, shut.id, { name: "Where", type: "rows", database: open.id });
    expect((await fieldsOf(james, open.id)).map((x) => x.name)).toEqual(["Linked rows"]);
    await dbs.point(maria, shut.id, there.id, f.id, `row:${here.id}`, true);
    const history = JSON.stringify((await dbs.row(james, open.id, here.id)).history);
    expect(history).toContain("added a row of a private database");
    expect(history).not.toContain("Hidden");
    expect(JSON.stringify((await dbs.row(maria, shut.id, there.id)).history)).toContain("Open row");
    // A link turned into text keeps its name to itself.
    const link = await dbs.addField(maria, open.id, { name: "See", type: "link" });
    await dbs.setCell(maria, open.id, here.id, link.id, `row:${there.id}`);
    const asked = await dbs.changeType(maria, open.id, link.id, "text");
    if (!asked.changed) await dbs.changeType(maria, open.id, link.id, "text", asked.confirm);
    expect(JSON.stringify(await dbs.open(james, open.id))).not.toContain("Hidden");
    // Deleting it for good takes its half of the pair along.
    await dbs.remove(maria, shut.id);
    await team.trash.erase(maria, "database", shut.id);
    expect((await fieldsOf(james, open.id)).map((x) => x.name)).toEqual(["See"]);
  });

  it("only tell the pages of people who can see them", async () => {
    const d = await dbs.create(maria, "Quiet", true);
    const c = await room("quiet", james);
    await team.shares.share(maria, { kind: "database", id: d.id }, c.id);
    const bus = createLiveBus(h);
    const got: string[] = [];
    const stop = [await bus.subscribe(james, (e) => ["databases", "rows"].includes(e.topic) && got.push(`james ${e.topic}`)), await bus.subscribe(lena, (e) => ["databases", "rows"].includes(e.topic) && got.push("lena"))];
    const row = await dbs.addRow(maria, d.id, { name: "x" });
    await dbs.comment(maria, d.id, row.id, "y");
    await dbs.body.presence(maria, row.id, "z");
    await expect.poll(() => got.length, { timeout: 3000 }).toBe(3);
    expect(got).toEqual(["james databases", "james databases", "james rows"]);
    stop.forEach((x) => x());
    await bus.close();
  });

  it("ask before anything in them becomes a task, which everyone can see", async () => {
    const shut = await dbs.create(maria, "Costs", true);
    const item = await dbs.addRow(maria, shut.id, { name: "Steel" });
    await expect(team.tasks.createFrom(maria, { kind: "row", id: item.id })).rejects.toThrow("not everyone can see this");
    expect((await team.tasks.createFrom(maria, { kind: "row", id: item.id }, true)).title).toBe("Steel");
  });

  it("keep favourites and mentions to those who can see them", async () => {
    const d = await dbs.create(maria, "Kept");
    await team.favourites.set(james, { kind: "database", id: d.id }, true);
    const n = await team.notes.create(maria, { title: "Mentions it", text: mentionToken({ label: "a database", kind: "database", id: d.id }) });
    await dbs.setPrivate(maria, d.id, true);
    expect(await team.favourites.list(james)).toEqual([]);
    expect((await team.notes.get(james, n.id)).linked).toEqual([]);
    expect((await team.notes.get(maria, n.id)).linked).toHaveLength(1);
    const [stored] = await db.select().from(tables.databases).where(eq(tables.databases.id, d.id));
    expect(stored!.isPrivate).toBe(true);
  });

  /** Two databases with a pair of fields between them, and a row in each. */
  const pair = async (name: string) => {
    const [a, b] = [await dbs.create(maria, `${name} A`), await dbs.create(james, `${name} B`)];
    const f = await dbs.addField(maria, a.id, { name: "B rows", type: "rows", database: b.id });
    const back = (await fieldsOf(james, b.id)).find((x) => x.relation?.database === a.id)!;
    return { a, b, f, back, ra: await dbs.addRow(maria, a.id, { name: "In A" }), rb: await dbs.addRow(james, b.id, { name: "Hush hush" }) };
  };

  it("can't be linked to by someone else while they're being made private", async () => {
    const { a, b, f, ra, rb } = await pair("Race");
    let linking: Promise<unknown> | undefined;
    let done = false;
    // What `setPrivate` does, stopped just before it's finished.
    await db.transaction(async (tx) => {
      await tx.select().from(tables.databases).where(eq(tables.databases.id, b.id)).for("update");
      await tx.update(tables.databases).set({ isPrivate: true }).where(eq(tables.databases.id, b.id));
      linking = dbs.point(maria, a.id, ra.id, f.id, `row:${rb.id}`, true).then(() => (done = true), (e: Error) => e);
      await new Promise((r) => setTimeout(r, 300));
      expect(done).toBe(false);
    });
    expect(await linking).toBeInstanceOf(Error);
    expect(JSON.stringify((await dbs.row(maria, a.id, ra.id)).history)).not.toContain("Hush hush");
  });

  it("can be linked from both sides at once", async () => {
    const { a, b, f, back, ra, rb } = await pair("Both");
    const more = await Promise.all([1, 2, 3, 4].map((n) => dbs.addRow(james, b.id, { name: `B${n}` })));
    await Promise.all([rb, ...more].flatMap((r, i) => [dbs.point(maria, a.id, ra.id, f.id, `row:${r.id}`, true), dbs.point(james, b.id, (more[i] ?? rb).id, back.id, `row:${ra.id}`, true)]));
    expect((await dbs.row(maria, a.id, ra.id)).row.data[f.id]).toHaveLength(5);
  });

  it("keep files added in a row to their owner, whatever the page thought", async () => {
    const d = await dbs.create(james, "With files");
    const r = await dbs.addRow(james, d.id, { name: "x" });
    const add = async (who: typeof maria) => (await team.files.upload(who, { name: "a.txt", bytes: Buffer.from("hello"), rowId: r.id, home: "shared" })).file.ownerId;
    expect(await add(maria)).toBeNull();
    await dbs.setPrivate(james, d.id, true);
    expect(await add(james)).toBe(james.user.id);
    await expect(add(maria)).rejects.toMatchObject(missing);
    await team.shares.share(james, { kind: "database", id: d.id }, (await room("Files room", james)).id);
    expect((await dbs.open(maria, d.id)).canChange).toBe(false);
    await expect(add(maria)).rejects.toMatchObject(missing);
    await expect(add(other)).rejects.toMatchObject(missing);
  });
});
