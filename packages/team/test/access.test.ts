import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { NAME } from "../src/table";
import { mentionToken, pictureToken } from "../src/text/index";
import { setup, type Setup } from "./helpers";

const h = (await setup()) as Setup;
describe.skipIf(!h)("who can use what", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const dbs = team?.databases;
  const typed = (text: string) => {
    const doc = new Y.Doc();
    doc.getText("body").insert(0, text);
    return Y.encodeStateAsUpdate(doc);
  };
  const png = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));

  it("gives a private note to people one by one", async () => {
    const note = await team.notes.create(maria, { title: "Pay review", text: "secret sums", isPrivate: true });
    const p = { kind: "note", id: note.id };
    const { file } = await team.files.upload(maria, { name: "pay.png", bytes: png, noteId: note.id });
    await expect(team.notes.get(james, note.id)).rejects.toThrow();
    await expect(team.access.set(james, p, james.user.id, "edit")).rejects.toThrow();
    await expect(team.access.set(maria, p, "usr_nobody", "read")).rejects.toThrow("isn't in this workspace");

    await team.access.set(maria, p, james.user.id, "read");
    expect((await team.notes.get(james, note.id)).canChange).toBe(false);
    expect((await team.search(james, "secret sums")).map((r) => r.id)).toEqual([note.id]);
    expect((await team.inbox.list(james)).some((i) => i.type === "shared")).toBe(true);
    await expect(team.notes.push(james, note.id, typed("x"))).rejects.toThrow("shared with you to read");
    await expect(team.notes.versions(james, note.id)).resolves.toEqual([]);
    expect((await team.files.content(james, file.id)).name).toBe("pay.png");
    await expect(team.files.rename(james, file.id, "x.png")).rejects.toThrow("to read");
    await expect(team.files.upload(james, { name: "a.png", bytes: png, noteId: note.id })).rejects.toThrow("can't see it");
    await expect(team.access.set(james, p, lena.user.id, "read")).rejects.toThrow("Only Maria");

    await team.access.set(maria, p, james.user.id, "edit");
    await team.notes.push(james, note.id, typed("and mine"));
    expect((await team.notes.get(maria, note.id)).note.text).toContain("and mine");
    await expect(team.notes.remove(james, note.id)).rejects.toThrow("Only Maria");
    await expect(team.notes.setPrivate(james, note.id, false)).rejects.toThrow();
    const added = (await team.files.upload(james, { name: "a.png", bytes: png, noteId: note.id })).file;
    expect((await team.files.get(maria, added.id)).file.ownerId).toBe(maria.user.id);
    // Someone else's private file can't be put where everyone sees it.
    await expect(team.files.move(james, file.id, { home: "shared" })).rejects.toThrow("Only the person who added");
    // A note started inside it is for the same people.
    const inner = await team.notes.create(james, { title: "Inner", parentId: note.id });
    expect(inner.isPrivate).toBe(true);
    expect((await team.notes.get(maria, inner.id)).canChange).toBe(true);
    await expect(team.notes.get(lena, inner.id)).rejects.toThrow();

    await team.access.set(maria, p, james.user.id, "none");
    await expect(team.notes.get(james, note.id)).rejects.toThrow();
    await expect(team.files.content(james, file.id)).rejects.toThrow();
    // Opened to everyone and closed again, nobody else has it.
    await team.access.set(maria, p, lena.user.id, "edit");
    await expect(team.notes.push(lena, note.id, typed("x"))).rejects.toThrow();
    await team.notes.setPrivate(maria, note.id, false);
    // Files added while it was private aren't opened with it.
    await expect(team.files.content(james, file.id)).rejects.toThrow();
    await expect(team.access.set(maria, p, james.user.id, "edit")).rejects.toThrow("Everyone can change this already");
    await team.notes.setPrivate(maria, note.id, true);
    await expect(team.notes.get(lena, note.id)).rejects.toThrow();
    await expect(team.files.content(james, file.id)).rejects.toThrow();
  });

  it("keeps a private database to its people", async () => {
    const id = (await dbs.create(james, "Salaries")).id;
    const open = (await dbs.create(james, "Staff")).id;
    const sum = await dbs.addField(james, id, { name: "Sum", type: "number" });
    const link = await dbs.addField(james, id, { name: "Who", type: "rows", database: open });
    const back = link.relation!.field;
    const row = (await dbs.addRow(james, id, { name: "Ann's pay", data: { [sum.id]: 10 } })).id;
    const ann = (await dbs.addRow(james, open, { name: "Ann" })).id;
    const total = await dbs.addField(james, open, { name: "Pay", type: "total", total: { via: back, of: sum.id, how: "sum" } });
    await team.pages.push(james, row, typed("raise due"));
    const p = { kind: "database", id };
    // An admin can limit it, but only its maker can hide it.
    await expect(dbs.setEveryone(maria, id, "none")).rejects.toThrow("Only the person who made");
    await expect(dbs.setEveryone(lena, id, "view")).rejects.toThrow();
    await dbs.setEveryone(james, id, "none");
    await dbs.point(james, id, row, link.id, `row:${ann}`, true);

    const cant = async (who: typeof maria) => {
      await expect(dbs.open(who, id)).rejects.toThrow("doesn't exist");
      await expect(dbs.row(who, id, row)).rejects.toThrow();
      await expect(dbs.exportCsv(who, id)).rejects.toThrow();
      await expect(dbs.setCell(who, id, row, NAME, "x")).rejects.toThrow();
      await expect(dbs.comment(who, id, row, "x")).rejects.toThrow();
      await expect(team.pages.pull(who, row, 0)).rejects.toThrow();
      await expect(team.pages.presence(who, row, "x")).rejects.toThrow();
      expect((await dbs.list(who)).some((d) => d.id === id)).toBe(false);
      expect((await dbs.choices(who)).some((d) => d.id === id)).toBe(false);
      expect(await dbs.named(who, id, "")).toEqual([]);
      expect(await dbs.facts(who, [row], p)).toEqual([]);
      expect((await team.search(who, "Ann's")).filter((r) => r.kind === "row")).toEqual([]);
      expect(await team.search(who, "raise due")).toEqual([]);
    };
    await cant(maria);
    await cant(other);
    // From the other side there's a link, but not where to, and no total of what's hidden.
    const seen = await dbs.row(maria, open, ann);
    expect(seen.refs).toEqual({});
    expect(seen.row.data[total.id]).toBeUndefined();
    expect(seen.database.fields.find((f) => f.id === total.id)!.broken).toContain("can't see it");
    expect(JSON.stringify(seen.history)).not.toContain("Ann's pay");
    expect((await dbs.row(james, open, ann)).row.data[total.id]).toBe(10);
    await expect(dbs.removeField(maria, open, back)).rejects.toThrow("another database");

    await team.access.set(james, p, maria.user.id, "read");
    expect(await dbs.open(maria, id)).toMatchObject({ canChange: false, canManage: false, total: 1 });
    await expect(dbs.setCell(maria, id, row, NAME, "x")).rejects.toThrow("not change it");
    await expect(team.pages.push(maria, row, typed("x"))).rejects.toThrow("not change it");
    await expect(dbs.setEveryone(maria, id, "edit")).rejects.toThrow();
    expect((await dbs.row(maria, open, ann)).row.data[total.id]).toBe(10);
    await team.access.set(james, p, maria.user.id, "edit");
    await dbs.setCell(maria, id, row, sum.id, 12);
    const { file } = await team.files.upload(maria, { name: "slip.png", bytes: png, databaseId: id });
    await expect(team.files.content(lena, file.id)).rejects.toThrow();
    expect((await team.files.content(james, file.id)).name).toBe("slip.png");
    await team.access.set(james, p, maria.user.id, "none");
    await cant(maria);

    // In the trash it's still nobody else's business.
    await dbs.remove(james, id);
    expect((await team.trash.list(maria)).some((x) => x.id === id)).toBe(false);
    await expect(team.trash.putBack(maria, "database", id)).rejects.toThrow("isn't in the trash");
    await team.trash.putBack(james, "database", id);
    await dbs.setEveryone(james, id, "edit");
    expect((await team.files.content(lena, file.id)).name).toBe("slip.png");
  });

  it("lets everyone look at a database that only some can change", async () => {
    const id = (await dbs.create(maria, "Prices")).id;
    await dbs.addRow(maria, id, { name: "Nails" });
    await dbs.setEveryone(maria, id, "view");
    expect(await dbs.open(james, id)).toMatchObject({ canChange: false, canManage: false, total: 1 });
    await expect(dbs.addRow(james, id, { name: "x" })).rejects.toThrow("Ask Maria");
    await expect(dbs.addField(james, (await dbs.create(james, "Mine")).id, { name: "P", type: "rows", database: id })).rejects.toThrow("another database");
    await team.access.set(maria, { kind: "database", id }, james.user.id, "edit");
    await dbs.addRow(james, id, { name: "Screws" });
  });

  it("publishes a note to the web", async () => {
    const secret = await team.notes.create(james, { title: "Hush", isPrivate: true });
    const note = await team.notes.create(maria, { title: "Hello" });
    const shown = (await team.files.upload(maria, { name: "in.png", bytes: png, noteId: note.id })).file.id;
    const own = (await team.files.upload(james, { name: "own.png", bytes: png, home: "private" })).file.id;
    const loose = (await team.files.upload(james, { name: "loose.png", bytes: png })).file.id;
    await team.notes.push(maria, note.id, typed(`${pictureToken({ label: "in", id: shown })}\n  - ask ${mentionToken({ label: "James", kind: "user", id: james.user.id })} about ${mentionToken({ label: "Hush", kind: "note", id: secret.id })}\n${pictureToken({ label: "own", id: own })}\n`));
    expect(await team.publishing.of(james, note.id)).toBeNull();
    await expect(team.publishing.set(lena, note.id, true)).rejects.toThrow();
    await expect(team.publishing.set(maria, secret.id, true)).rejects.toThrow();
    await team.publishing.set(james, note.id, true);
    const { id } = (await team.publishing.of(maria, note.id))!;
    const page = await team.publishing.read(id);
    expect(page.title).toBe("Hello");
    expect(page.text).toContain("\n  - ask @James about (note only members can see)");
    expect(page.text).not.toContain("Hush");
    expect((await team.publishing.image(id, shown)).mimeType).toBe("image/png");
    await expect(team.publishing.image(id, own)).rejects.toThrow();
    await expect(team.publishing.image(id, loose)).rejects.toThrow();
    // What was added while it was private stays out of a page that isn't.
    await team.notes.setPrivate(maria, note.id, true);
    await team.publishing.set(maria, note.id, true);
    const again = (await team.publishing.of(maria, note.id))!.id;
    expect(again).not.toBe(id);
    await team.publishing.image(again, shown);
    await team.notes.setPrivate(maria, note.id, false);
    await expect(team.publishing.image(again, shown)).rejects.toThrow();
    await expect(team.publishing.read("nope")).rejects.toThrow("doesn't exist");
    await team.notes.remove(maria, note.id);
    await expect(team.publishing.read(again)).rejects.toThrow();
    await team.trash.putBack(maria, "note", note.id);
    await team.publishing.read(again);
    await team.notes.setPrivate(maria, note.id, true);
    await expect(team.publishing.read(again)).rejects.toThrow();
  });
});
