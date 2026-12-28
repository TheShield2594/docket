import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { NOTE_DEPTH, TRASH_DAYS } from "../src/model";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = await setup();
const later = () => new Date(Date.now() + (TRASH_DAYS + 1) * 86_400_000);
const missing = { code: "not_found" };

describe.skipIf(!h)("trash, nested notes, templates, favourites and comments on notes", () => {
  let { team, maria, james, lena, other } = {} as Setup;
  beforeAll(() => void ({ team, maria, james, lena, other } = h!));
  afterAll(() => h?.drop());
  const titles = async (s: Setup["maria"]) => (await team.trash.list(s)).map((t) => t.title);

  describe("notes inside notes", () => {
    it("shows where a note is, and what's inside", async () => {
      const top = await team.notes.create(maria, { title: "Handbook" });
      const mid = await team.notes.create(james, { title: "Holidays", parentId: top.id });
      const low = await team.notes.create(maria, { title: "Carry-over", parentId: mid.id });
      expect((await team.notes.get(lena, low.id)).path.map((p) => p.title)).toEqual(["Handbook", "Holidays"]);
      expect((await team.notes.get(lena, top.id)).children.map((c) => c.title)).toEqual(["Holidays"]);
      expect((await team.notes.list(lena)).find((n) => n.id === low.id)?.parentId).toBe(mid.id);
      expect((await team.notes.places(maria, mid.id)).map((p) => p.label)).not.toEqual(expect.arrayContaining([expect.stringContaining("Holidays")]));
      await expect(team.notes.move(maria, top.id, low.id)).rejects.toMatchObject({ code: "invalid" });
      await expect(team.notes.move(maria, top.id, top.id)).rejects.toMatchObject({ code: "invalid" });
      await expect(team.notes.move(lena, low.id, null)).rejects.toThrow();
      await expect(team.notes.move(other, low.id, null)).rejects.toMatchObject(missing);
      await team.notes.move(james, low.id, null);
      expect((await team.notes.get(lena, low.id)).path).toEqual([]);
    });

    it("can't be made into a loop by two moves at once", async () => {
      const [a, b] = [await team.notes.create(maria, { title: "A" }), await team.notes.create(maria, { title: "B" })];
      const done = await Promise.allSettled([team.notes.move(maria, a.id, b.id), team.notes.move(james, b.id, a.id)]);
      expect(done.map((d) => d.status).sort()).toEqual(["fulfilled", "rejected"]);
    });

    it("only goes so deep", async () => {
      let parentId: string | undefined;
      for (let i = 0; i < NOTE_DEPTH; i++) parentId = (await team.notes.create(maria, { title: `Level ${i}`, parentId })).id;
      await expect(team.notes.create(maria, { title: "Too deep", parentId })).rejects.toMatchObject({ code: "invalid" });
      const pair = await team.notes.create(maria, { title: "Pair" });
      await team.notes.create(maria, { title: "Pair's", parentId: pair.id });
      const almost = (await team.notes.get(maria, parentId!)).path.at(-1)!;
      await expect(team.notes.move(maria, pair.id, almost.id)).rejects.toMatchObject({ code: "invalid" });
    });

    it("keeps each note's privacy its own, and doesn't tell of a private parent", async () => {
      const diary = await team.notes.create(maria, { title: "Diary", isPrivate: true });
      expect((await team.notes.create(maria, { title: "Monday", parentId: diary.id })).isPrivate).toBe(true);
      const open = await team.notes.create(maria, { title: "Open one", parentId: diary.id, isPrivate: false });
      const seen = await team.notes.get(james, open.id);
      expect([seen.path, seen.note.parentId]).toEqual([[], null]);
      expect((await team.notes.list(james)).find((n) => n.id === open.id)?.parentId).toBeNull();
      await expect(team.notes.create(james, { title: "x", parentId: diary.id })).rejects.toMatchObject(missing);
      const his = await team.notes.create(james, { title: "James's" });
      await expect(team.notes.move(james, his.id, diary.id)).rejects.toMatchObject(missing);
      await expect(team.notes.move(maria, his.id, diary.id)).rejects.toMatchObject({ code: "invalid" });
    });

    it("hides one's own notes inside with it, but not other people's, and opens only itself", async () => {
      const top = await team.notes.create(maria, { title: "Budget" });
      const own = await team.notes.create(maria, { title: "Pay", parentId: top.id });
      const his = await team.notes.create(james, { title: "Desks", parentId: top.id });
      await team.notes.setPrivate(maria, top.id, true);
      await expect(team.notes.get(james, own.id)).rejects.toMatchObject(missing);
      expect((await team.notes.get(james, his.id)).path).toEqual([]);
      await team.notes.setPrivate(maria, top.id, false);
      await expect(team.notes.get(james, own.id)).rejects.toMatchObject(missing);
    });
  });

  describe("the trash", () => {
    it("hides a note everywhere, and puts it back as it was", async () => {
      const task = await team.tasks.create(maria, { title: "Order wombats" });
      const n = await team.notes.create(maria, { title: "Wombat plan", text: `For ${mentionToken({ label: "it", kind: "task", id: task.id })} and ${mentionToken({ label: "James", kind: "user", id: james.user.id })}` });
      await team.notes.comment(james, n.id, "Looks right");
      const unread = await team.inbox.unread(james);
      await expect(team.notes.remove(james, n.id)).rejects.toThrow();
      await team.notes.remove(maria, n.id);
      await expect(team.notes.get(maria, n.id)).rejects.toMatchObject(missing);
      await expect(team.notes.pull(maria, n.id, 0)).rejects.toMatchObject(missing);
      await expect(team.notes.push(maria, n.id, new Uint8Array([0, 0]))).rejects.toMatchObject(missing);
      await expect(team.notes.versions(maria, n.id)).resolves.toEqual([]);
      expect((await team.search(maria, "wombat")).map((r) => r.kind)).toEqual(["task"]);
      expect((await team.tasks.get(maria, task.id)).linked).toEqual([]);
      expect(await team.inbox.unread(james)).toBe(unread - 1);
      expect(await titles(maria)).toContain("Wombat plan");
      expect(await titles(james)).not.toContain("Wombat plan");
      await expect(team.trash.list(lena)).rejects.toThrow();
      await expect(team.trash.putBack(james, "note", n.id)).rejects.toMatchObject(missing);
      await expect(team.trash.erase(other, "note", n.id)).rejects.toMatchObject(missing);
      await expect(team.trash.putBack(maria, "canvas", n.id)).rejects.toMatchObject(missing);
      await team.trash.putBack(maria, "note", n.id);
      const back = await team.notes.get(maria, n.id);
      expect(back.history).toHaveLength(1);
      expect(back.linked.map((l) => l.title)).toEqual(["Order wombats"]);
    });

    it("never shows an admin that someone's private note was deleted", async () => {
      const n = await team.notes.create(james, { title: "James's secret", isPrivate: true });
      await team.notes.remove(james, n.id);
      expect(await titles(maria)).not.toContain("James's secret");
      await expect(team.trash.erase(maria, "note", n.id)).rejects.toMatchObject(missing);
      expect(await titles(james)).toContain("James's secret");
    });

    it("takes what's inside along, brings that back, and leaves what isn't theirs to delete", async () => {
      const top = await team.notes.create(james, { title: "Move" });
      const mid = await team.notes.create(james, { title: "Boxes", parentId: top.id });
      const hers = await team.notes.create(maria, { title: "Van", parentId: mid.id });
      const before = await team.notes.create(james, { title: "Gone before", parentId: top.id });
      await team.notes.remove(james, before.id);
      await team.notes.remove(james, top.id);
      expect((await team.notes.get(james, hers.id)).path).toEqual([]);
      const listed = await team.trash.list(james);
      expect(listed.find((t) => t.id === top.id)?.along).toBe(1);
      expect(listed.some((t) => t.id === mid.id)).toBe(false);
      await team.trash.putBack(james, "note", top.id);
      expect((await team.notes.get(james, hers.id)).path.map((p) => p.title)).toEqual(["Move", "Boxes"]);
      await expect(team.notes.get(james, before.id)).rejects.toMatchObject(missing);
    });

    it("lets people save their own notes from one an admin deleted", async () => {
      const top = await team.notes.create(maria, { title: "Old wiki" });
      const his = await team.notes.create(james, { title: "James's page", parentId: top.id });
      const third = await team.notes.create(james, { title: "James's other page", parentId: top.id });
      await team.notes.remove(maria, top.id);
      expect(await titles(james)).toEqual(expect.arrayContaining(["James's page", "James's other page"]));
      await team.trash.putBack(james, "note", his.id);
      await team.trash.erase(maria, "note", top.id);
      expect((await team.notes.get(james, his.id)).path).toEqual([]);
      await expect(team.trash.putBack(james, "note", third.id)).rejects.toMatchObject(missing);
    });

    it("hides one's own notes further in, past what one can't see or has thrown away", async () => {
      const top = await team.notes.create(maria, { title: "Top" });
      const mid = await team.notes.create(james, { title: "Middle", parentId: top.id });
      const low = await team.notes.create(maria, { title: "Low", parentId: mid.id });
      const { file } = await team.files.upload(maria, { name: "low.txt", bytes: new TextEncoder().encode("x"), noteId: low.id });
      const binned = await team.notes.create(maria, { title: "Binned", parentId: top.id });
      const theirs = await team.notes.create(james, { title: "Theirs", parentId: binned.id });
      await team.notes.remove(maria, binned.id);
      await team.notes.setPrivate(james, mid.id, true);
      expect((await team.notes.get(maria, low.id)).note.isPrivate).toBe(false);
      expect((await team.notes.get(maria, top.id)).along).toEqual({ removed: 0, hidden: 2 });
      await team.notes.setPrivate(maria, top.id, true);
      await expect(team.notes.get(lena, low.id)).rejects.toMatchObject(missing);
      await expect(team.files.content(lena, file.id)).rejects.toMatchObject(missing);
      await team.trash.putBack(maria, "note", binned.id);
      await expect(team.notes.get(lena, binned.id)).rejects.toMatchObject(missing);
      expect((await team.notes.get(lena, theirs.id)).note.isPrivate).toBe(false);
    });

    it("won't delete someone else's note for good along with one's own", async () => {
      const top = await team.notes.create(james, { title: "James's top" });
      const hers = await team.notes.create(maria, { title: "Maria's inside", parentId: top.id });
      await team.notes.remove(maria, top.id);
      await team.trash.erase(james, "note", top.id);
      await team.trash.putBack(maria, "note", hers.id);
      expect((await team.notes.get(maria, hers.id)).note.title).toBe("Maria's inside");
    });

    it("keeps canvases, databases and rows too", async () => {
      const c = await team.canvases.create(maria, { title: "Sketch" });
      await team.canvases.remove(maria, c.id);
      await team.trash.putBack(maria, "canvas", c.id);
      expect((await team.canvases.get(maria, c.id)).note.title).toBe("Sketch");

      const d = await team.databases.create(james, "Suppliers");
      const f = await team.databases.addField(james, d.id, { name: "State", type: "choice", options: ["New", "Old"] });
      const row = await team.databases.addRow(james, d.id, { name: "Quokka Ltd", data: { [f.id]: f.options![0]!.id } });
      await team.databases.removeRow(james, d.id, row.id);
      expect((await team.databases.open(james, d.id)).total).toBe(0);
      expect((await team.databases.list(james)).find((x) => x.id === d.id)?.count).toBe(0);
      expect(await team.search(james, "quokka")).toEqual([]);
      await expect(team.databases.setCell(james, d.id, row.id, "name", "x")).rejects.toMatchObject(missing);
      expect((await team.databases.addRow(james, d.id, { name: "Next" })).number).toBe(2);
      // Fields can change meanwhile, and the row still fits when it's back.
      expect(await team.databases.changeType(james, d.id, f.id, "text")).toEqual({ changed: true });
      expect((await team.trash.list(james)).find((t) => t.id === row.id)).toMatchObject({ title: "Quokka Ltd", where: "Suppliers" });
      await team.trash.putBack(james, "row", row.id);
      expect((await team.databases.row(james, d.id, row.id)).row.data[f.id]).toBe("New");

      await team.databases.removeRow(james, d.id, row.id);
      await team.databases.remove(james, d.id);
      await expect(team.databases.open(james, d.id)).rejects.toMatchObject(missing);
      expect((await team.databases.choices(james)).some((x) => x.id === d.id)).toBe(false);
      // The row can't come back without its database.
      await expect(team.trash.putBack(james, "row", row.id)).rejects.toMatchObject(missing);
      await team.trash.putBack(james, "database", d.id);
      expect((await team.databases.open(james, d.id)).rows.map((r) => r.name)).toEqual(["Next"]);
      await expect(team.trash.erase(james, "database", d.id)).rejects.toMatchObject(missing);
    });

    it("empties itself after a while, and not before", async () => {
      const n = await team.notes.create(maria, { title: "Forgettable" });
      const kid = await team.notes.create(maria, { title: "Also forgettable", parentId: n.id });
      const d = await team.databases.create(maria, "Forgettable too");
      const row = await team.databases.addRow(maria, d.id, { name: "r" });
      await team.databases.comment(maria, d.id, row.id, "hm");
      await team.notes.comment(maria, n.id, "hm");
      await team.notes.remove(maria, n.id);
      await team.databases.remove(maria, d.id);
      await team.trash.tidy();
      expect(await titles(maria)).toEqual(expect.arrayContaining(["Forgettable", "Forgettable too"]));
      await team.trash.tidy(later());
      expect(await team.trash.list(maria)).toEqual([]);
      const left = await h!.db.execute(sql`SELECT id FROM team_notes WHERE id IN (${n.id}, ${kid.id}) UNION ALL SELECT id FROM team_rows WHERE id = ${row.id} UNION ALL SELECT id FROM team_comments WHERE entity_id IN (${n.id}, ${row.id})`);
      expect(left.rows).toEqual([]);
    });
  });

  it("lets a choice go that only a row in the trash uses, and says so in the row", async () => {
    const d = await team.databases.create(maria, "Vans");
    const f = await team.databases.addField(maria, d.id, { name: "State", type: "choice", options: ["New", "Old"] });
    const row = await team.databases.addRow(maria, d.id, { name: "Van", data: { [f.id]: f.options![1]!.id } });
    await team.databases.removeRow(maria, d.id, row.id);
    await team.databases.updateField(james, d.id, f.id, { name: "State", options: [f.options![0]!] });
    await team.trash.putBack(maria, "row", row.id);
    const back = await team.databases.row(maria, d.id, row.id);
    expect(back.row.data).toEqual({});
    expect(back.history.some((x) => x.type === "change" && x.row.detail.from?.includes("“Old”"))).toBe(true);
  });

  it("hides a note in the trash with the one it was in, and its files", async () => {
    const top = await team.notes.create(maria, { title: "Budget 2" });
    const pay = await team.notes.create(maria, { title: "Pay 2", parentId: top.id });
    const { file } = await team.files.upload(maria, { name: "pay.txt", bytes: new TextEncoder().encode("x"), noteId: pay.id });
    await team.notes.setTemplate(maria, (await team.notes.create(maria, { title: "Form", parentId: top.id })).id, true);
    expect((await team.notes.get(maria, top.id)).along).toEqual({ removed: 2, hidden: 2 });
    expect((await team.notes.get(james, top.id)).along).toEqual({ removed: 0, hidden: 0 });
    await team.notes.remove(maria, pay.id);
    await team.notes.setPrivate(maria, top.id, true);
    await team.trash.putBack(maria, "note", pay.id);
    await expect(team.notes.get(james, pay.id)).rejects.toMatchObject(missing);
    await expect(team.files.get(james, file.id)).rejects.toMatchObject(missing);
  });

  it("doesn't let links from the trash crowd out the rest", async () => {
    const c = await team.contacts.create(maria, { name: "Bo" });
    const d = await team.databases.create(maria, "Calls");
    const f = await team.databases.addField(maria, d.id, { name: "Who", type: "link" });
    for (let i = 0; i < 205; i++) await team.databases.addRow(maria, d.id, { name: `${i}`, data: { [f.id]: `contact:${c.id}` } });
    await team.notes.create(maria, { title: "About Bo", text: mentionToken({ label: "Bo", kind: "contact", id: c.id }) });
    await team.databases.remove(maria, d.id);
    expect((await team.linked(maria, { kind: "contact", id: c.id })).map((l) => l.title)).toEqual(["About Bo"]);
  });

  it("starts notes from templates", async () => {
    const t = await team.notes.create(maria, { title: "Meeting", text: `## Agenda\n${mentionToken({ label: "James", kind: "user", id: james.user.id })}` });
    await expect(team.notes.create(james, { title: "x", templateId: t.id })).rejects.toMatchObject(missing);
    await team.notes.setTemplate(maria, t.id, true);
    await team.inbox.markSeen(james, [{ kind: "note", id: t.id }]);
    const unread = await team.inbox.unread(james);
    const made = await team.notes.create(maria, { title: "Monday", templateId: t.id });
    expect((await team.notes.get(maria, made.id)).note).toMatchObject({ title: "Monday", isTemplate: false, text: expect.stringContaining("## Agenda") });
    expect(await team.inbox.unread(james)).toBe(unread);
    const secret = await team.notes.create(maria, { title: "Mine", text: "x", isPrivate: true });
    await team.notes.setTemplate(maria, secret.id, true);
    expect((await team.notes.templates(james)).map((x) => x.title)).toEqual(["Meeting"]);
    await expect(team.notes.create(james, { title: "x", templateId: secret.id })).rejects.toMatchObject(missing);
    await expect(team.notes.create(maria, { title: "x", parentId: t.id })).rejects.toMatchObject({ code: "invalid" });
  });

  it("keeps favourites per person, and only what they can see", async () => {
    const n = await team.notes.create(maria, { title: "Rota" });
    const about = { kind: "note", id: n.id };
    await team.favourites.set(lena, about, true);
    await team.favourites.set(lena, about, true);
    // With as many as there can be, one that's there already is still no trouble.
    const many = await Promise.all(Array.from({ length: 49 }, (_, i) => team.notes.create(maria, { title: `Fav ${i}` })));
    for (const m of many) await team.favourites.set(lena, { kind: "note", id: m.id }, true);
    await team.favourites.set(lena, about, true);
    await expect(team.favourites.set(lena, { kind: "note", id: (await team.notes.create(maria, { title: "One more" })).id }, true)).rejects.toThrow("at most");
    for (const m of many) await team.favourites.set(lena, { kind: "note", id: m.id }, false);
    expect((await team.favourites.list(lena)).map((f) => f.title)).toEqual(["Rota"]);
    expect(await team.favourites.list(maria)).toEqual([]);
    await team.notes.remove(maria, n.id);
    expect(await team.favourites.list(lena)).toEqual([]);
    await team.trash.putBack(maria, "note", n.id);
    expect(await team.favourites.has(lena, about)).toBe(true);
    await team.notes.setPrivate(maria, n.id, true);
    expect(await team.favourites.list(lena)).toEqual([]);
    await team.favourites.set(lena, about, false);
    await expect(team.favourites.set(lena, about, true)).rejects.toMatchObject(missing);
    // Ones she can't see any more don't use up her room.
    await team.favourites.set(lena, { kind: "note", id: (await team.notes.create(maria, { title: "Soon hidden" })).id }, true);
    const hidden = (await team.favourites.list(lena))[0]!;
    for (let i = 0; i < 49; i++) await team.favourites.set(lena, { kind: "note", id: (await team.notes.create(maria, { title: `F${i}` })).id }, true);
    const more = { kind: "note", id: (await team.notes.create(maria, { title: "One more" })).id };
    await expect(team.favourites.set(lena, more, true)).rejects.toMatchObject({ code: "invalid" });
    await team.notes.setPrivate(maria, hidden.id, true);
    await team.favourites.set(lena, more, true);
    await expect(team.favourites.set(lena, { kind: "comment", id: "x" }, true)).rejects.toMatchObject({ code: "invalid" });
  });

  it("lets whoever can read a note comment, and tells the people in the discussion", async () => {
    const n = await team.notes.create(maria, { title: "Menu" });
    await team.notes.comment(lena, n.id, "No nuts please");
    await team.notes.comment(james, n.id, "Agreed");
    expect((await team.inbox.list(maria)).some((i) => i.type === "comment" && i.about.id === n.id)).toBe(true);
    expect((await team.inbox.list(lena)).some((i) => i.type === "comment" && i.about.id === n.id)).toBe(true);
    await team.notes.setPrivate(maria, n.id, true);
    await expect(team.notes.comment(james, n.id, "Still?")).rejects.toMatchObject(missing);
    const count = (await team.inbox.list(james)).length;
    await team.notes.comment(maria, n.id, "Just me now");
    expect(await team.inbox.list(james)).toHaveLength(count);
  });
});
