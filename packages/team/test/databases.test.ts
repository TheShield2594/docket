import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { asc, eq } from "drizzle-orm";
import { toNames } from "../src/formula";
import * as tables from "../src/server/db/schema";
import { mentionToken } from "../src/text/index";
import { notes } from "../src/server/db/schema";
import { FIELD_TYPES, fromList, isFixed, NAME, TABLE_LIMITS, type CellValue, type FieldType, type TableField, type ViewConfig } from "../src/table";
import { setup, type Setup } from "./helpers";

it("reads names with commas between them", () => {
  expect(fromList('Good, "a, ""b""" ,c')).toEqual(["Good", 'a, "b"', "c"]);
  for (const bad of ['Good, "never closed', 'Good, "closed" more', '"never closed']) expect(fromList(bad)).toBeUndefined();
});

const h = (await setup()) as Setup;
describe.skipIf(!h)("databases", () => {
  afterAll(() => h?.drop());
  const { team, db, maria, james, lena, other } = h ?? ({} as Setup);
  const dbs = team?.databases;
  const view = (x: Partial<ViewConfig>): ViewConfig => ({ layout: "table", filters: [], ...x });
  const names = async (id: string, x: Partial<ViewConfig>, who = maria) => (await dbs.open(who, id, { config: view(x) })).rows.map((r) => r.name);
  const fieldsOf = async (id: string) => (await dbs.open(maria, id)).database.fields;
  /** Agrees to whatever it asks. */
  const change = async (who: typeof maria, db: string, field: string, to: string) => {
    const r = await dbs.changeType(who, db, field, to);
    return r.changed ? r : dbs.changeType(who, db, field, to, r.confirm);
  };
  let id = "";
  const f = {} as Record<FieldType, TableField>;
  let task = "";

  it("makes a table with every kind of field", async () => {
    id = (await dbs.create(maria, "Suppliers")).id;
    for (const type of FIELD_TYPES.filter((t) => !["rows", "total", "formula"].includes(t))) f[type] = await dbs.addField(maria, id, { name: `The ${type}`, type, options: ["Big", "Small"] });
    task = (await team.tasks.create(maria, { title: "Call them" })).id;
    const [big, small] = f.choice.options!;
    const row = (name: string, x: Partial<Record<FieldType, CellValue>>) => dbs.addRow(maria, id, { name, data: Object.fromEntries(Object.entries(x).map(([k, v]) => [f[k as FieldType].id, v])) });
    await row("Acme", { text: "paper", number: 10, date: "2027-01-02", choice: small!.id, person: james.user.id, checkbox: true, link: `task:${task}` });
    await row("Bolt", { text: "Pens", number: 9.5, date: "2026-12-31", choice: big!.id, person: maria.user.id });
    await row("Cork", {});
    await expect(row("x", { date: "2027-02-30" })).rejects.toThrow("real date");
    await expect(row("x", { number: "ten" })).rejects.toThrow("isn't a number");
    await expect(row("x", { choice: "nope" })).rejects.toThrow("from the list");
    await expect(row("x", { person: "usr_other" })).rejects.toThrow("isn't in this workspace");
    await expect(row("x", { link: "task:nope" })).rejects.toThrow("can't see it");
    await expect(dbs.addField(maria, id, { name: "the TEXT", type: "text" })).rejects.toThrow("already a field");
    await expect(dbs.addRow(lena, id, { name: "x" })).rejects.toThrow();
    await expect(dbs.open(other, id)).rejects.toThrow("doesn't exist");
  });

  it("filters and sorts, with empty cells last", async () => {
    const by = (type: FieldType, desc = false) => names(id, { sort: { field: f[type].id, desc } });
    expect(await by("number")).toEqual(["Bolt", "Acme", "Cork"]);
    expect(await by("number", true)).toEqual(["Acme", "Bolt", "Cork"]);
    expect(await by("choice")).toEqual(["Bolt", "Acme", "Cork"]);
    expect(await by("person")).toEqual(["Acme", "Bolt", "Cork"]);
    const where = (type: FieldType, op: string, value?: string, who = maria) => names(id, { filters: [{ field: f[type].id, op: op as never, value }] }, who);
    expect(await where("text", "has", "PEN")).toEqual(["Bolt"]);
    expect(await where("number", "less", "10")).toEqual(["Bolt"]);
    expect(await where("date", "after", "2026-12-31")).toEqual(["Acme"]);
    expect(await where("choice", "isnt", f.choice.options![0]!.id)).toEqual(["Acme", "Cork"]);
    expect(await where("person", "is", "me", james)).toEqual(["Acme"]);
    expect(await where("checkbox", "empty")).toEqual(["Bolt", "Cork"]);
    expect(await where("link", "filled")).toEqual(["Acme"]);
    // One that makes no sense is left out, not matched against nothing.
    expect(await where("number", "has", "1")).toHaveLength(3);
  });

  it("saves views for everyone", async () => {
    const v = await dbs.saveView(james, id, { name: "Big ones", config: view({ layout: "board", groupBy: f.choice.id, filters: [{ field: f.number.id, op: "more", value: "9.6" }] }) });
    const seen = await dbs.open(lena, id, { viewId: v.id });
    expect(seen.config).toMatchObject({ layout: "board", groupBy: f.choice.id });
    expect(seen.rows.map((r) => r.name)).toEqual(["Acme"]);
    await expect(dbs.saveView(lena, id, { name: "x", config: view({}) })).rejects.toThrow();
  });

  it("links, mentions, finds and discusses rows", async () => {
    const [acme] = (await dbs.open(maria, id)).rows;
    expect((await team.tasks.get(maria, task)).linked.map((l) => l.title)).toEqual(["Acme"]);
    expect((await team.search(lena, "paper")).map((r) => `${r.kind} ${r.title}`)).toContain("row Acme");
    expect((await team.search(lena, "small")).map((r) => r.title)).toContain("Acme");
    expect((await team.search(other, "paper"))).toEqual([]);
    const chan = await team.chat.createChannel(maria, { name: "buying" });
    await team.chat.post(maria, chan.id, `Look at ${mentionToken({ label: "Acme", kind: "row", id: acme!.id })}`);
    await dbs.comment(lena, id, acme!.id, "Good prices");
    const r = await dbs.row(maria, id, acme!.id);
    expect(r.linked.map((l) => l.kind).sort()).toEqual(["message", "task"]);
    expect(r.history.map((x) => x.type)).toEqual(["change", "comment"]);
    const inbox = await team.inbox.list(james);
    expect(inbox.filter((n) => n.about.title === "Acme").map((n) => n.type).sort()).toEqual(["assigned", "comment"]);
  });

  it("shows a link only to people who may see it", async () => {
    const note = await team.notes.create(maria, { title: "Secret plan", isPrivate: true });
    const row = await dbs.addRow(maria, id, { name: "Private", data: { [f.link.id]: `note:${note.id}` } });
    expect((await dbs.open(maria, id)).refs[`note:${note.id}`]?.title).toBe("Secret plan");
    expect((await dbs.open(james, id)).refs[`note:${note.id}`]).toBeUndefined();
    expect((await dbs.exportCsv(james, id)).csv).not.toContain("Secret");
    await change(maria, id, f.link.id, "text");
    expect(JSON.stringify(await dbs.open(james, id))).not.toContain("Secret");
    // And back, with the link whole.
    await change(maria, id, f.link.id, "link");
    expect((await dbs.row(maria, id, row.id)).refs[`note:${note.id}`]?.title).toBe("Secret plan");
    expect((await fieldsOf(id)).some((x) => x.name.includes("before"))).toBe(false);
    await dbs.removeRow(maria, id, row.id);
  });

  it("never loses a value when a field changes type, whatever it was and becomes", async () => {
    const values: Partial<Record<FieldType, string[]>> = { text: ["10", "1.50", "007", "2027-01-02", "2027-1-2", "Yes", "no", "Big", " spaced", "James Reyes", "x".repeat(200), "=1+1", mentionToken({ label: "James Reyes", kind: "user", id: james.user.id }), "1e400"] };
    const kinds = FIELD_TYPES.filter((t) => !isFixed(t));
    for (const from of kinds)
      for (const to of kinds.filter((t) => t !== from)) {
        const d = (await dbs.create(maria, `${from} to ${to}`)).id;
        const field = await dbs.addField(maria, d, { name: "V", type: from, options: ["Big", "2027-01-02", "10", "Leeds, UK", '5" pipe'] });
        const cells: CellValue[] = { text: values.text!, number: [0, -1.5, 1e21, 1], date: ["2027-01-02"], choice: field.options?.map((o) => o.id) ?? [], choices: [field.options?.map((o) => o.id) ?? [], [field.options?.[3]?.id ?? ""], [field.options?.[4]?.id ?? "", field.options?.[0]?.id ?? ""]], person: [james.user.id], checkbox: [true], link: [`task:${task}`, `user:${james.user.id}`], files: [], rows: [], total: [], formula: [] }[from];
        for (const v of cells) await dbs.addRow(maria, d, { name: "", data: { [field.id]: v } });
        const before = (await dbs.open(maria, d)).rows;
        const asked = await dbs.changeType(maria, d, field.id, to);
        // Asking changes nothing.
        if (!asked.changed) {
          expect((await dbs.open(maria, d)).rows).toEqual(before);
          await change(maria, d, field.id, to);
        }
        const now = await dbs.open(maria, d);
        const keep = now.database.fields.find((x) => x.name === "V (before)");
        expect(!!keep).toBe(!asked.changed);
        const kept = now.rows.filter((r) => keep && r.data[keep.id] !== undefined);
        if (!asked.changed) expect(kept).toHaveLength(asked.kept);
        // Changing it back, or reading what was kept, gives every value again.
        const again = await change(maria, d, field.id, from);
        expect(again.changed).toBe(true);
        const back = await dbs.open(maria, d);
        const options = back.database.fields.find((x) => x.id === field.id)!.options;
        const say = (v: CellValue | undefined, o: TableField["options"]) => (from === "choice" ? o?.find((x) => x.id === v)?.name : from === "choices" ? (v as string[] | undefined)?.map((id) => o?.find((x) => x.id === id)?.name) : v);
        for (const [i, r] of back.rows.entries()) {
          const was = say(before[i]!.data[field.id], field.options);
          const text = keep && r.data[keep.id];
          if (text === undefined) expect(say(r.data[field.id], options), `${from} → ${to}`).toEqual(was);
          else expect(String(text), `${from} → ${to}`).toContain(from === "person" ? james.user.id : from === "link" ? String(was).split(":")[1] : from === "checkbox" ? "Yes" : from === "choices" ? (was as string[])[0] : String(was));
        }
      }
  });

  it("asks again if the values changed, and keeps links up to date", async () => {
    const d = (await dbs.create(maria, "Agreed")).id;
    const v = await dbs.addField(maria, d, { name: "V", type: "text" });
    const row = await dbs.addRow(maria, d, { name: "Points", data: { [v.id]: `task:${task}` } });
    const more = await dbs.addRow(maria, d, { name: "More", data: { [v.id]: "words" } });
    const asked = await dbs.changeType(maria, d, v.id, "link");
    if (asked.changed) throw new Error("It should ask.");
    await dbs.setCell(james, d, more.id, v.id, "other words");
    expect(await dbs.changeType(maria, d, v.id, "link", asked.confirm)).toMatchObject({ changed: false, kept: 2 });
    await change(maria, d, v.id, "link");
    expect((await dbs.row(maria, d, row.id)).linked.map((l) => l.kind)).toEqual(["task"]);
    // Turning people into text mentions them, but tells nobody.
    const who = await dbs.addField(maria, d, { name: "Who", type: "person" });
    await dbs.setCell(maria, d, row.id, who.id, james.user.id);
    const told = (await team.inbox.list(james)).length;
    await change(maria, d, who.id, "text");
    expect((await team.inbox.list(james)).length).toBe(told);
  });

  it("asks about choices that are used, and renames them everywhere", async () => {
    const [big, small] = f.choice.options!;
    await expect(dbs.updateField(maria, id, f.choice.id, { name: "Size", options: [big!] })).rejects.toThrow("“Small” is chosen in 1 row");
    await dbs.updateField(maria, id, f.choice.id, { name: "Size", options: [big!, { id: small!.id, name: "Tiny" }], add: ["Huge"] });
    expect((await fieldsOf(id)).find((x) => x.id === f.choice.id)).toMatchObject({ name: "Size", options: [{ name: "Big" }, { id: small!.id, name: "Tiny" }, { name: "Huge" }] });
    expect((await team.search(maria, "tiny")).map((r) => r.title)).toContain("Acme");
    await expect(dbs.updateField(maria, id, f.choice.id, { name: "Size", add: ["big"] })).rejects.toThrow("same name");
  });

  it("holds several choices", async () => {
    const d = (await dbs.create(maria, "Tags")).id;
    const tags = await dbs.addField(maria, d, { name: "Tags", type: "choices", options: ["Red", "Green, dark", "Blue"] });
    const [red, green, blue] = tags.options!.map((o) => o.id) as [string, string, string];
    const a = await dbs.addRow(maria, d, { name: "A", data: { [tags.id]: [blue, red, red] } });
    await dbs.addRow(maria, d, { name: "B", data: { [tags.id]: [green] } });
    await dbs.addRow(maria, d, { name: "C", data: { [tags.id]: [] } });
    await dbs.addRow(maria, d, { name: "D", data: { [tags.id]: [red] } });
    expect((await dbs.row(maria, d, a.id)).row.data).toEqual({ [tags.id]: [blue, red] });
    const where = (op: string, value?: string) => names(d, { filters: [{ field: tags.id, op: op as never, value }] });
    expect(await where("has", red)).toEqual(["A", "D"]);
    expect(await where("hasnt", red)).toEqual(["B", "C"]);
    expect(await where("empty")).toEqual(["C"]);
    expect(await names(d, { sort: { field: tags.id, desc: false } })).toEqual(["D", "A", "B", "C"]);
    await expect(dbs.setCell(maria, d, a.id, tags.id, ["nope"])).rejects.toThrow("from the list");
    await expect(dbs.setCell(maria, d, a.id, tags.id, red)).rejects.toThrow("has changed");
    expect((await team.search(maria, "green, dark")).map((r) => r.title)).toContain("B");
    await expect(dbs.updateField(maria, d, tags.id, { name: "Tags", options: [{ id: red, name: "Red" }] })).rejects.toThrow("is chosen in 1 row");
    const { csv } = await dbs.exportCsv(maria, d);
    await dbs.importCsv(maria, { id: d, bytes: Buffer.from(csv) });
    const all = (await dbs.open(maria, d)).rows;
    expect(all.slice(4).map((r) => r.data)).toEqual(all.slice(0, 4).map((r) => r.data));
    // The trash doesn't hold a choice, but the row's other ones stay.
    await dbs.updateField(maria, d, tags.id, { name: "Tags", add: ["Old"] });
    const old = (await fieldsOf(d))[0]!.options![3]!;
    await dbs.setCell(maria, d, a.id, tags.id, [red, old.id]);
    await dbs.removeRow(maria, d, a.id);
    await dbs.updateField(maria, d, tags.id, { name: "Tags", options: tags.options });
    await team.trash.putBack(maria, "row", a.id);
    expect((await dbs.row(maria, d, a.id)).row.data).toEqual({ [tags.id]: [red] });
    // To one choice and back: the same choices, unused ones too.
    await dbs.setCell(maria, d, a.id, tags.id, [red]);
    for (const r of (await dbs.open(maria, d)).rows) if ((r.data[tags.id] as string[] | undefined)?.length === 2) await dbs.setCell(maria, d, r.id, tags.id, [blue]);
    expect(await dbs.changeType(maria, d, tags.id, "choice")).toEqual({ changed: true });
    expect(await dbs.changeType(maria, d, tags.id, "choices")).toEqual({ changed: true });
    expect((await fieldsOf(d))[0]!.options).toEqual(tags.options);
  });

  it("places rows by their dates, and moves them", async () => {
    const d = (await dbs.create(maria, "Plan")).id;
    await expect(dbs.saveView(maria, d, { name: "x", config: view({ layout: "calendar" }) })).rejects.toThrow("needs a date field");
    const from = await dbs.addField(maria, d, { name: "From", type: "date" });
    const to = await dbs.addField(maria, d, { name: "To", type: "date" });
    const add = async (name: string, a?: string, b?: string) => (await dbs.addRow(maria, d, { name, data: { [from.id]: a ?? null, [to.id]: b ?? null } })).id;
    const long = await add("Long", "2027-01-20", "2027-03-02");
    await add("Later", "2027-02-10");
    await add("Backwards", "2027-02-05", "2027-01-01");
    await add("Never");
    await add("March", "2027-03-01");
    const config = view({ layout: "timeline", dateBy: from.id, endBy: to.id });
    const seen = await dbs.open(maria, d, { config, span: { from: "2027-02-01", to: "2027-02-28" } });
    expect(seen.rows.map((r) => r.name)).toEqual(["Long", "Backwards", "Later"]);
    expect(seen).toMatchObject({ total: 5, undated: 1, config: { layout: "timeline", dateBy: from.id, endBy: to.id } });
    const o = { dateBy: from.id, endBy: to.id };
    const dates = async () => Object.values((await dbs.row(maria, d, long)).row.data);
    await dbs.moveDays(james, d, long, { ...o, days: 9 });
    expect(await dates()).toEqual(["2027-01-29", "2027-03-11"]);
    await dbs.moveDays(james, d, long, { ...o, days: -90, end: true });
    expect(await dates()).toEqual(["2027-01-29", "2027-01-29"]);
    await expect(dbs.moveDays(lena, d, long, { ...o, days: 1 })).rejects.toThrow();
    await expect(dbs.moveDays(maria, d, long, { dateBy: from.id, days: 1, end: true })).rejects.toThrow("no field");
    // With only an end, that's what moves, back too.
    const ending = await add("Ending", undefined, "2027-04-10");
    await dbs.moveDays(maria, d, ending, { ...o, days: -3, end: true });
    expect((await dbs.row(maria, d, ending)).row.data).toEqual({ [to.id]: "2027-04-07" });
    // Without its date field, the view is a table.
    await dbs.removeField(maria, d, from.id);
    await dbs.removeField(maria, d, to.id);
    expect((await dbs.open(maria, d, { config })).config.layout).toBe("table");
  });

  it("keeps to the most rows one can be linked to, from both sides at once", async () => {
    const list = (n: string) => ["Name", ...Array.from({ length: TABLE_LIMITS.linked + 1 }, (_, i) => `${n}${i}`)].join("\n");
    const [a, b] = [await dbs.importCsv(maria, { name: "Left", bytes: Buffer.from(list("l")) }), await dbs.importCsv(maria, { name: "Right", bytes: Buffer.from(list("r")) })];
    const f = await dbs.addField(maria, a.id, { name: "R", type: "rows", database: b.id });
    const ids = async (d: string) => (await db.select({ id: tables.tableRows.id }).from(tables.tableRows).where(eq(tables.tableRows.databaseId, d)).orderBy(asc(tables.tableRows.number))).map((r) => r.id);
    const [left, right] = [await ids(a.id), await ids(b.id)];
    await db.insert(tables.rowLinks).values(right.slice(0, TABLE_LIMITS.linked - 1).map((x) => ({ relation: f.relation!.id, ...(f.relation!.side === "a" ? { a: left[0]!, b: x } : { a: x, b: left[0]! }) })));
    const both = await Promise.allSettled([dbs.point(maria, a.id, left[0]!, f.id, `row:${right.at(-1)}`, true), dbs.point(james, b.id, right.at(-2)!, f.relation!.field, `row:${left[0]}`, true)]);
    expect(both.map((x) => x.status).sort()).toEqual(["fulfilled", "rejected"]);
    // One that's linked already is no trouble.
    await dbs.point(maria, a.id, left[0]!, f.id, `row:${right[0]}`, true);
  });

  it("links rows of two databases from both sides", async () => {
    const [p, t] = [await dbs.create(maria, "Projects"), await dbs.create(maria, "Jobs")];
    const jobs = await dbs.addField(maria, p.id, { name: "Jobs", type: "rows", database: t.id });
    const pair = (await fieldsOf(t.id))[0]!;
    expect(pair).toMatchObject({ name: "Projects", type: "rows", relation: { database: p.id, field: jobs.id, side: "b" } });
    await expect(dbs.addField(other, p.id, { name: "x", type: "rows", database: t.id })).rejects.toThrow();
    await expect(dbs.addField(maria, p.id, { name: "x", type: "rows", database: "dbs_nope" })).rejects.toThrow("doesn't exist");
    await expect(dbs.addField(maria, p.id, { name: "x", type: "rows", database: t.id, pairName: "projects" })).rejects.toThrow("already a field");
    const row = async (d: string, name: string) => (await dbs.addRow(maria, d, { name })).id;
    const [north, south, paint, roof] = [await row(p.id, "North"), await row(p.id, "South"), await row(t.id, "Paint, white"), await row(t.id, "Roof")];
    const link = (d: string, r: string, f: string, to: string, on = true, who = maria) => dbs.point(who, d, r, f, `row:${to}`, on);
    await link(p.id, north, jobs.id, roof);
    await link(t.id, paint, pair.id, north, true, james);
    await link(p.id, north, jobs.id, roof);
    const of = async (d: string, r: string, f: string) => ((await dbs.row(maria, d, r)).row.data[f] as string[] | undefined) ?? [];
    expect(await of(p.id, north, jobs.id)).toEqual([`row:${roof}`, `row:${paint}`]);
    expect(await of(t.id, roof, pair.id)).toEqual([`row:${north}`]);
    expect((await dbs.open(lena, p.id)).refs[`row:${paint}`]?.title).toBe("Paint, white");
    expect((await dbs.row(maria, t.id, roof)).history.some((x) => x.type === "change" && x.row.detail.to === "added “North”")).toBe(true);
    await expect(link(p.id, north, jobs.id, south)).rejects.toThrow("doesn't exist");
    await expect(link(p.id, north, jobs.id, roof, true, lena)).rejects.toThrow();
    await expect(dbs.setCell(maria, p.id, north, jobs.id, [])).resolves.toBeUndefined();
    await expect(dbs.setCell(maria, p.id, north, jobs.id, [`row:${south}`])).rejects.toThrow("has changed");
    expect(await names(p.id, { filters: [{ field: jobs.id, op: "filled" }] })).toEqual(["North"]);
    expect(await dbs.filled(maria, t.id)).toEqual({ [pair.id]: 2 });
    await expect(dbs.changeType(maria, p.id, jobs.id, "text")).rejects.toThrow("Add a new field");
    // Changing something else in the row leaves what it's linked to alone.
    await dbs.setCell(maria, p.id, north, NAME, "North wing");
    expect(await of(p.id, north, jobs.id)).toHaveLength(2);

    // In the trash a row isn't shown as linked, and it's linked again once it's back.
    await dbs.removeRow(maria, t.id, roof);
    expect(await of(p.id, north, jobs.id)).toEqual([`row:${paint}`]);
    await team.trash.putBack(maria, "row", roof);
    expect(await of(p.id, north, jobs.id)).toEqual([`row:${roof}`, `row:${paint}`]);
    await dbs.remove(maria, t.id);
    expect(await of(p.id, north, jobs.id)).toEqual([]);
    await team.trash.putBack(maria, "database", t.id);

    // Files round-trip, and rows can be given by name.
    const { csv } = await dbs.exportCsv(maria, p.id);
    await dbs.importCsv(maria, { id: p.id, bytes: Buffer.from(csv) });
    const copy = (await dbs.open(maria, p.id)).rows[2]!;
    expect(copy.data[jobs.id]).toEqual([`row:${roof}`, `row:${paint}`]);
    await dbs.importCsv(maria, { id: p.id, bytes: Buffer.from('Name,Jobs\nEast,"roof, ""Paint, white"""') });
    expect((await dbs.open(maria, p.id)).rows.at(-1)!.data[jobs.id]).toEqual([`row:${roof}`, `row:${paint}`]);
    await expect(dbs.importCsv(maria, { id: p.id, bytes: Buffer.from("Name,Jobs\nWest,Nope") })).rejects.toThrow("isn't a list of rows");

    await link(t.id, roof, pair.id, north, false);
    expect(await of(p.id, north, jobs.id)).toEqual([`row:${paint}`]);
    // Both halves go together, whichever is deleted.
    await dbs.removeField(james, t.id, pair.id);
    expect(await fieldsOf(p.id)).toEqual([]);

    // Within one database, and gone from the other when a database is deleted for good.
    const blocks = await dbs.addField(maria, t.id, { name: "Blocks", type: "rows", database: t.id, pairName: "Blocked by" });
    await link(t.id, paint, blocks.id, roof);
    expect(await of(t.id, roof, blocks.relation!.field)).toEqual([`row:${paint}`]);
    expect(await of(t.id, roof, blocks.id)).toEqual([]);
    await dbs.addField(maria, p.id, { name: "Jobs", type: "rows", database: t.id });
    await dbs.remove(maria, t.id);
    await team.trash.erase(maria, "database", t.id);
    expect(await fieldsOf(p.id)).toEqual([]);
  });

  it("lets people make and delete pairs at the same time", async () => {
    const [x, y] = [await dbs.create(maria, "X"), await dbs.create(maria, "Y")];
    const made = await Promise.all(Array.from({ length: 8 }, (_, i) => dbs.addField(i % 2 ? james : maria, i % 2 ? x.id : y.id, { name: `P${i}`, type: "rows", database: i % 2 ? y.id : x.id })));
    expect(await fieldsOf(x.id)).toHaveLength(8);
    await Promise.allSettled(made.flatMap((m, i) => [dbs.removeField(maria, i % 2 ? x.id : y.id, m.id), dbs.removeField(james, m.relation!.database, m.relation!.field)]));
    expect([...(await fieldsOf(x.id)), ...(await fieldsOf(y.id))]).toEqual([]);
  });

  it("totals linked rows and works out formulas", async () => {
    const [p, t] = [(await dbs.create(maria, "Builds")).id, (await dbs.create(maria, "Tasks")).id];
    const cost = await dbs.addField(maria, t, { name: "Cost", type: "number" });
    const vat = await dbs.addField(maria, t, { name: "With VAT", type: "formula", formula: "round([Cost] * 1.2, 2)" });
    const due = await dbs.addField(maria, t, { name: "Due", type: "date" });
    const done = await dbs.addField(maria, t, { name: "Done", type: "checkbox" });
    await expect(dbs.addField(maria, p, { name: "x", type: "total" })).rejects.toThrow("add a field for rows");
    const jobs = await dbs.addField(maria, p, { name: "Jobs", type: "rows", database: t });
    const total = (name: string, of: string | undefined, how: string) => dbs.addField(maria, p, { name, type: "total", total: { via: jobs.id, of, how } });
    const n = await total("Number", undefined, "count");
    const sum = await total("Total", cost.id, "sum");
    const gross = await total("Gross", vat.id, "sum");
    const last = await total("Last", due.id, "latest");
    const pct = await total("Progress", done.id, "percent");
    const list = await total("What", NAME, "list");
    await expect(total("Bad", due.id, "sum")).rejects.toThrow("another kind");
    const state = await dbs.addField(james, p, { name: "State", type: "formula", formula: 'if([Progress] = 100, "Finished", if([Last] < today(), "Late", "On time"))' });
    const big = await dbs.addField(james, p, { name: "Big", type: "formula", formula: "[Total] > 100" });
    await expect(dbs.addField(lena, p, { name: "x", type: "formula", formula: "1" })).rejects.toThrow();
    await expect(dbs.addField(maria, p, { name: "x", type: "formula", formula: "[Nope] + 1" })).rejects.toThrow("no field called “Nope”");

    const build = (await dbs.addRow(maria, p, { name: "House" })).id;
    await dbs.addRow(maria, p, { name: "Shed" });
    const add = async (name: string, c: number, d: string, ok: boolean) => {
      const { id: r } = await dbs.addRow(maria, t, { name, data: { [cost.id]: c, [due.id]: d, [done.id]: ok } });
      await dbs.point(maria, p, build, jobs.id, `row:${r}`, true);
      return r;
    };
    await add("Walls", 100.1, "2027-01-10", true);
    const roof = await add("Roof", 50.2, "2027-02-10", false);
    const of = async (today?: string) => (await dbs.row(lena, p, build, today)).row.data;
    expect(await of("2027-02-10")).toMatchObject({ [n.id]: 2, [sum.id]: 150.3, [gross.id]: 180.36, [last.id]: "2027-02-10", [pct.id]: 50, [list.id]: "Walls, Roof", [state.id]: "On time", [big.id]: true });
    expect((await of("2027-02-11"))[state.id]).toBe("Late");
    // None of it is kept in the row, or can be written to.
    await dbs.setCell(maria, p, build, NAME, "The house");
    await expect(dbs.setCell(maria, p, build, sum.id, 1)).rejects.toThrow("worked out");
    // Views use them like any other.
    expect(await names(p, { filters: [{ field: sum.id, op: "more", value: "150" }] })).toEqual(["The house"]);
    expect(await names(p, { filters: [{ field: big.id, op: "empty" }] })).toEqual(["Shed"]);
    expect(await names(p, { sort: { field: n.id, desc: false } })).toEqual(["Shed", "The house"]);
    const { csv } = await dbs.exportCsv(maria, p);
    expect(csv).toContain("50%");
    await dbs.importCsv(maria, { id: p, bytes: Buffer.from(csv) });
    expect((await dbs.open(maria, p)).rows[2]!.data[sum.id]).toBe(150.3);
    // The trash doesn't count.
    await dbs.removeRow(maria, t, roof);
    expect(await of()).toMatchObject({ [n.id]: 1, [sum.id]: 100.1, [state.id]: "Finished" });

    // Renaming changes nothing. Changing what it uses says why it stopped, and it's put right again.
    await dbs.updateField(maria, t, cost.id, { name: "Price" });
    expect((await of())[gross.id]).toBe(120.12);
    await change(maria, t, cost.id, "text");
    const broken = Object.fromEntries((await fieldsOf(p)).map((x) => [x.name, x.broken]));
    expect(broken).toMatchObject({ Number: undefined, Total: expect.stringContaining("another kind"), Gross: expect.stringContaining("problem"), Big: expect.stringContaining("“Total”") });
    expect((await of())[sum.id]).toBeUndefined();
    await change(maria, t, cost.id, "number");
    expect((await of())[sum.id]).toBe(100.1);
    // No going round, in one database or between two.
    await expect(dbs.updateField(maria, p, big.id, { name: "Big", formula: "[Big] = true" })).rejects.toThrow("circle");
    const pair = (await fieldsOf(t)).find((x) => x.type === "rows")!;
    await expect(dbs.addField(maria, t, { name: "x", type: "total", total: { via: pair.id, of: sum.id, how: "sum" } })).rejects.toThrow("linked rows itself");
    await expect(total("Pairs", pair.id, "filled")).rejects.toThrow("linked rows itself");
    expect((await dbs.targets(maria, p))[t]!.map((x) => x.name)).toEqual(["Price", "With VAT", "Due", "Done"]);
    // A new name while the other database is in the trash leaves the total as it was.
    await dbs.remove(maria, t);
    await dbs.updateField(maria, p, sum.id, { name: "Sum", total: { via: jobs.id, of: cost.id, how: "sum" } });
    await team.trash.putBack(maria, "database", t);
    expect((await fieldsOf(p)).find((x) => x.id === sum.id)).toMatchObject({ name: "Sum", total: { via: jobs.id, of: cost.id, how: "sum" } });
    await dbs.removeField(maria, p, jobs.id);
    expect((await fieldsOf(p)).find((x) => x.name === "Sum")!.broken).toContain("deleted");
    // One that's broken can still be renamed.
    await dbs.updateField(maria, p, state.id, { name: "Status", formula: toNames(state.formula!, await fieldsOf(p)) });
    expect((await dbs.open(maria, p, { config: view({ sort: { field: sum.id, desc: true } }) })).config.sort).toBeUndefined();
  });

  it("totals a full database quickly", async () => {
    const lines = Array.from({ length: 5000 }, (_, i) => `r${i},${i}`).join("\n");
    const a = (await dbs.importCsv(maria, { name: "Many", bytes: Buffer.from(`Name,N\n${lines}`) })).id;
    const field = (await fieldsOf(a))[0]!;
    await dbs.changeType(maria, a, field.id, "number");
    const b = (await dbs.create(maria, "Sides")).id;
    const link = await dbs.addField(maria, b, { name: "Of", type: "rows", database: a });
    await dbs.importCsv(maria, { id: b, bytes: Buffer.from(`Name,Of\n${Array.from({ length: 5000 }, (_, i) => `s${i},r${i}`).join("\n")}`) });
    const sum = await dbs.addField(maria, b, { name: "Sum", type: "total", total: { via: link.id, of: field.id, how: "sum" } });
    const twice = await dbs.addField(maria, b, { name: "Twice", type: "formula", formula: "[Sum] * 2" });
    const start = Date.now();
    const { rows } = await dbs.open(maria, b, { config: view({ sort: { field: twice.id, desc: true } }) });
    expect(rows[0]!.data).toMatchObject({ [sum.id]: 4999, [twice.id]: 9998 });
    const took = Date.now() - start;
    console.log("5,000 totals:", took, "ms");
    expect(took).toBeLessThan(3000);
  }, 30_000);

  it("offers rows that aren't linked yet, and holds both ends to the limit", async () => {
    const jobs = (await dbs.importCsv(maria, { name: "Work", bytes: Buffer.from(`Name\n${Array.from({ length: 1001 }, (_, i) => `job ${i}`).join("\n")}`) })).id;
    const places = (await dbs.create(maria, "Places")).id;
    const link = await dbs.addField(maria, places, { name: "Work", type: "rows", database: jobs });
    const here = (await dbs.addRow(maria, places, { name: "North" })).id;
    const ask = async () => (await dbs.named(maria, jobs, "job", { row: here, relation: link.relation!.id, side: "a" })).map((r) => r.id);
    const first = await ask();
    expect(first).toHaveLength(20);
    for (const r of first) await dbs.point(maria, places, here, link.id, `row:${r}`, true);
    const next = await ask();
    expect(next).toHaveLength(20);
    expect(next.filter((r) => first.includes(r))).toEqual([]);
    // From the other side, by file and by hand.
    const many = (n: number) => dbs.importCsv(maria, { id: jobs, bytes: Buffer.from(`Name,Places\n${Array.from({ length: n }, (_, i) => `more ${i},North`).join("\n")}`) });
    await expect(many(981)).rejects.toThrow("Nothing was imported");
    await many(980);
    await expect(dbs.point(maria, jobs, next[0]!, link.relation!.field, `row:${here}`, true)).rejects.toThrow("“North” is linked to 1,000 rows");
  }, 20_000);

  it("deletes paired databases for good while their fields change", async () => {
    for (let i = 0; i < 6; i++) {
      const [x, y] = [(await dbs.create(maria, "X")).id, (await dbs.create(maria, "Y")).id];
      const f = await dbs.addField(maria, x, { name: "F", type: "rows", database: y });
      await dbs.remove(maria, y);
      const done = await Promise.allSettled([team.trash.erase(maria, "database", y), dbs.removeField(maria, x, f.id), dbs.addField(maria, x, { name: "G", type: "text" })]);
      expect(JSON.stringify(done.flatMap((r) => (r.status === "rejected" ? [String(r.reason), String((r.reason as Error).cause)] : [])))).not.toContain("deadlock");
      expect((await fieldsOf(x)).map((z) => z.name)).toEqual(["G"]);
    }
  });

  it("gives a row a page of its own", async () => {
    const id = (await dbs.create(maria, "Projects")).id;
    const other = (await dbs.create(maria, "Secret")).id;
    const row = (await dbs.addRow(maria, id, { name: "Garden" })).id;
    const { pages } = team;
    const write = (s: typeof maria, to: string, text: string) => {
      const doc = new Y.Doc();
      doc.getText("body").insert(0, text);
      return pages.push(s, to, Y.encodeStateAsUpdate(doc));
    };
    expect(await pages.pull(lena, row, 0)).toEqual({ seq: 0, update: null });
    expect(await pages.text(lena, row)).toBeNull();
    await write(james, row, `Dig the *pond* with @[James](user:${james.user.id}) @[Secret](database:${other})`);
    expect((await pages.text(lena, row))!.text).toContain("pond");
    await expect(write(lena, row, "x")).rejects.toThrow();
    await expect(write(maria, "row_nope", "x")).rejects.toThrow("doesn't exist");
    await expect(pages.pull(maria, "row_nope", 0)).rejects.toThrow("doesn't exist");
    // It's found, read and linked as the row, and isn't a note.
    expect((await team.search(lena, "the *pond")).map((r) => `${r.kind}:${r.id}`)).toEqual([`row:${row}`]);
    expect((await dbs.row(maria, id, row)).linked.map((l) => l.title)).toEqual(["Secret"]);
    expect((await team.notes.list(maria)).some((n) => n.id === row)).toBe(false);
    await expect(team.notes.get(maria, row)).rejects.toThrow();
    await expect(team.notes.remove(maria, row)).rejects.toThrow();
    // Changing a cell keeps what the page links to.
    await dbs.setCell(maria, id, row, NAME, "The garden @[Maria](user:x)");
    expect((await dbs.row(maria, id, row)).linked.map((l) => l.title)).toEqual(["Secret"]);
    // It goes to the trash and comes back with the row.
    await dbs.removeRow(maria, id, row);
    await expect(pages.text(maria, row)).rejects.toThrow();
    expect(await team.search(maria, "the *pond")).toEqual([]);
    await team.trash.putBack(maria, "row", row);
    expect((await pages.text(maria, row))!.text).toContain("pond");
    await dbs.removeRow(maria, id, row);
    await team.trash.erase(maria, "row", row);
    expect(await db.select().from(notes).where(eq(notes.id, row))).toEqual([]);
  });

  it("starts rows from templates", async () => {
    const id = (await dbs.create(maria, "Events")).id;
    const people = (await dbs.create(maria, "Crew")).id;
    const size = await dbs.addField(maria, id, { name: "Size", type: "number" });
    const crew = await dbs.addField(maria, id, { name: "Crew", type: "rows", database: people });
    const ann = (await dbs.addRow(maria, people, { name: "Ann" })).id;
    const t = (await dbs.addRow(maria, id, { name: "Wedding", data: { [size.id]: 80 }, isTemplate: true })).id;
    await dbs.point(maria, id, t, crew.id, `row:${ann}`, true);
    await db.transaction((tx) => team.pages.write(tx, maria, t, "- [ ] Book the hall"));
    // A template isn't one of the rows, from either side.
    expect((await dbs.open(maria, id)).total).toBe(0);
    expect((await dbs.list(maria)).find((d) => d.id === id)!.count).toBe(0);
    expect((await dbs.row(maria, people, ann)).row.data[crew.relation!.field]).toBeUndefined();
    expect(await dbs.named(maria, id, "")).toEqual([]);
    expect(await team.search(maria, "Book the hall")).toEqual([]);
    expect(await dbs.templates(lena, id)).toEqual([{ id: t, name: "Wedding" }]);
    const made = (await dbs.addRow(james, id, { name: "Smiths", templateId: t })).id;
    const { row } = await dbs.row(james, id, made);
    expect(row).toMatchObject({ name: "Smiths", isTemplate: false, data: { [size.id]: 80, [crew.id]: [`row:${ann}`] } });
    expect((await team.pages.text(james, made))!.text).toBe("- [ ] Book the hall");
    await expect(dbs.addRow(james, id, { name: "x", templateId: made })).rejects.toThrow("template doesn't exist");
    const copy = await dbs.copyRow(james, id, made);
    expect(copy.name).toBe("Smiths (copy)");
    expect((await dbs.row(maria, people, ann)).row.data[crew.relation!.field]).toEqual([`row:${made}`, `row:${copy.id}`]);
    const again = await dbs.copyRow(james, id, made, true);
    expect((await dbs.templates(maria, id)).map((x) => x.name)).toEqual(["Wedding", "Smiths"]);
    await dbs.removeRow(james, id, again.id);
    expect(await dbs.templates(maria, id)).toHaveLength(1);
    await expect(dbs.copyRow(lena, id, made)).rejects.toThrow();
  });

  it("holds files, shown only to people who may see them", async () => {
    const d = (await dbs.create(maria, "Contracts")).id;
    const papers = await dbs.addField(maria, d, { name: "Papers", type: "files" });
    const row = (await dbs.addRow(maria, d, { name: "Lease" })).id;
    const up = async (name: string, home?: "private" | "shared") => (await team.files.upload(maria, { name, bytes: new TextEncoder().encode(name), ...(home ? { home } : {}) } as never)).file.id;
    const [open, secret] = [await up("lease.pdf", "shared"), await up("salary.pdf", "private")];
    await dbs.point(maria, d, row, papers.id, `file:${open}`, true);
    await dbs.point(maria, d, row, papers.id, `file:${secret}`, true);
    const seen = await dbs.row(james, d, row);
    expect(seen.row.data[papers.id]).toHaveLength(2);
    expect(Object.values(seen.refs).map((r) => r.title)).toEqual(["lease.pdf"]);
    expect((await dbs.exportCsv(james, d)).csv).not.toContain("salary");
    await expect(dbs.point(james, d, row, papers.id, `task:${task}`, true)).rejects.toThrow("isn't a file");
    // Someone who can't see one of them can still change the others.
    await dbs.point(james, d, row, papers.id, `file:${open}`, false);
    expect((await dbs.row(maria, d, row)).row.data[papers.id]).toEqual([`file:${secret}`]);
    expect((await dbs.row(maria, d, row)).linked.map((l) => l.kind)).toEqual(["file"]);
    await dbs.point(maria, d, row, papers.id, `file:${secret}`, false);
    expect((await dbs.row(maria, d, row)).row.data).toEqual({});
  });

  it("exports safely, and imports what it exported", async () => {
    await dbs.addRow(maria, id, { name: "=cmd()", data: { [f.text.id]: '@SUM(1), "quoted"\nline', [f.number.id]: -3 } });
    const { csv, name } = await dbs.exportCsv(maria, id);
    expect(name).toBe("suppliers.csv");
    expect(csv).toContain("'=cmd()");
    expect(csv).toContain(`"'@SUM(1), ""quoted""`);
    const before = (await dbs.open(maria, id)).rows;
    const n = before.length;
    expect((await dbs.importCsv(maria, { id, bytes: Buffer.from(csv) })).rows).toBe(n);
    const after = (await dbs.open(maria, id)).rows;
    expect(after.slice(n).map((r) => [r.name, r.data])).toEqual(before.map((r) => [r.name, r.data]));
    expect((await dbs.exportCsv(maria, id, { config: view({ filters: [{ field: NAME, op: "is", value: "bolt" }] }) })).csv.trim().split("\r\n")).toHaveLength(3);
  });

  it("imports all of a file or none of it", async () => {
    const before = (await dbs.open(maria, id)).total;
    const file = (x: string) => dbs.importCsv(maria, { id, bytes: Buffer.from(x) });
    await expect(file("Name,The number,New\nA,1,x\nB,many,y")).rejects.toThrow("Nothing was imported. Row 3, The number: “many” isn't a number.");
    await expect(file('Name,"The')).rejects.toThrow("never closed");
    const now = await dbs.open(maria, id);
    expect(now.total).toBe(before);
    expect(now.database.fields.some((x) => x.name === "New")).toBe(false);
    const start = Date.now();
    await expect(file(`Name,${Array.from({ length: 50_000 }, (_, i) => `f${i}`).join(",")}`)).rejects.toThrow("50 fields");
    expect(Date.now() - start).toBeLessThan(1000);
    const made = await dbs.importCsv(maria, { name: "contacts.csv", bytes: Buffer.from("Company;City\nAcme;Leeds\nBolt;\n") });
    const d = await dbs.open(maria, made.id);
    expect(d.database.name).toBe("contacts");
    expect(d.rows.map((r) => [r.name, Object.values(r.data)])).toEqual([["Acme", ["Leeds"]], ["Bolt", []]]);
    await expect(dbs.importCsv(lena, { name: "x", bytes: Buffer.from("a\n1") })).rejects.toThrow();
  });

  it("deletes cleanly, and handles a full table", async () => {
    await dbs.removeField(maria, id, f.link.id);
    expect((await team.tasks.get(maria, task)).linked.filter((l) => l.detail === "Suppliers")).toEqual([]);
    await expect(dbs.remove(james, id)).rejects.toThrow();
    await dbs.remove(maria, id);
    expect((await team.search(maria, "paper")).filter((r) => r.kind === "row")).toEqual([]);

    const big = await dbs.importCsv(maria, { name: "Big", bytes: Buffer.from(`Name,N\n${Array.from({ length: 5000 }, (_, i) => `r${i},${i}`).join("\n")}`) });
    const [n] = await fieldsOf(big.id);
    const start = Date.now();
    expect(await dbs.changeType(maria, big.id, n!.id, "number")).toEqual({ changed: true });
    expect((await dbs.open(maria, big.id, { config: view({ sort: { field: n!.id, desc: true } }), page: 50 })).rows.at(-1)!.name).toBe("r0");
    expect(Date.now() - start).toBeLessThan(5000);
    await expect(dbs.addRow(maria, big.id, { name: "one more" })).rejects.toThrow("5,000 rows");
  });
});
