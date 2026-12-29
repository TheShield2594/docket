import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { makeAnchor } from "../src/note-anchor";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const h = await setup();
const missing = { code: "not_found" };
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

describe.skipIf(!h)("discussions, and how notes look", () => {
  let { team, maria, james, lena, other } = {} as Setup;
  beforeAll(() => void ({ team, maria, james, lena, other } = h!));
  afterAll(() => h?.drop());

  const said = async (s: Setup["maria"], id: string) => (await team.notes.get(s, id)).history.flatMap((x) => (x.type === "comment" ? [x.row] : []));
  const inbox = async (s: Setup["maria"], id: string) => (await team.inbox.list(s)).filter((n) => n.entityId === id).map((n) => n.excerpt);

  it("lets only its author change or delete a comment", async () => {
    const n = await team.notes.create(maria, { title: "Budget" });
    const c = await team.notes.comment(lena, n.id, "Too hihg");
    for (const s of [maria, james]) {
      await expect(team.comments.edit(s, c.id, "x")).rejects.toMatchObject({ code: "invalid" });
      await expect(team.comments.remove(s, c.id)).rejects.toMatchObject({ code: "invalid" });
    }
    await expect(team.comments.edit(other, c.id, "x")).rejects.toMatchObject(missing);
    await expect(team.comments.edit(null, c.id, "x")).rejects.toThrow();
    await expect(team.comments.edit(lena, c.id, "  ")).rejects.toMatchObject({ code: "invalid" });
    expect(await inbox(maria, n.id)).toEqual(["Too hihg"]);
    await team.comments.edit(lena, c.id, `Too high, ${mentionToken({ label: "James", kind: "user", id: james.user.id })}`);
    expect(await said(james, n.id)).toMatchObject([{ body: expect.stringContaining("Too high"), editedAt: expect.any(Date) }]);
    // What people were told follows, and someone named only now hears of it.
    expect(await inbox(maria, n.id)).toEqual(["Too high, @James"]);
    expect(await inbox(james, n.id)).toEqual(["Too high, @James"]);
    await team.comments.remove(lena, c.id);
    expect(await said(james, n.id)).toEqual([]);
    expect([await inbox(maria, n.id), await inbox(james, n.id)]).toEqual([[], []]);
    await expect(team.comments.remove(lena, c.id)).rejects.toMatchObject(missing);
  });

  it("keeps the place of a deleted comment while it has answers", async () => {
    const n = await team.notes.create(maria, { title: "Room" });
    const c = await team.notes.comment(james, n.id, "Blue?");
    const a = await team.notes.comment(lena, n.id, "Green", { parentId: c.id });
    await expect(team.notes.comment(maria, n.id, "Deeper", { parentId: a.id })).rejects.toMatchObject(missing);
    const elsewhere = await team.notes.create(maria, { title: "Other" });
    await expect(team.notes.comment(maria, elsewhere.id, "x", { parentId: c.id })).rejects.toMatchObject(missing);
    expect(await inbox(james, n.id)).toEqual(["Green"]);
    await team.comments.remove(james, c.id);
    expect((await said(maria, n.id)).map((x) => [x.body, !!x.deletedAt])).toEqual([["", true], ["Green", false]]);
    await team.comments.remove(lena, a.id);
    expect(await said(maria, n.id)).toEqual([]);
  });

  it("resolves a discussion and opens it again", async () => {
    const n = await team.notes.create(maria, { title: "Date" });
    const c = await team.notes.comment(lena, n.id, "Friday?");
    const mine = await team.notes.comment(james, n.id, "Or Monday");
    await team.comments.resolve(james, c.id, true);
    expect((await said(maria, n.id))[0]).toMatchObject({ resolvedBy: james.user.id, resolvedAt: expect.any(Date) });
    // Someone who can only read can settle what they started, and nothing else.
    await team.comments.resolve(lena, c.id, false);
    expect((await said(maria, n.id))[0]).toMatchObject({ resolvedBy: null, resolvedAt: null });
    await expect(team.comments.resolve(lena, mine.id, true)).rejects.toThrow();
    await expect(team.comments.resolve(other, c.id, true)).rejects.toMatchObject(missing);
    await team.comments.resolve(lena, c.id, true);
    const a = await team.notes.comment(maria, n.id, "Wait", { parentId: c.id });
    expect((await said(maria, n.id))[0]).toMatchObject({ resolvedAt: null });
    await expect(team.comments.resolve(maria, a.id, true)).rejects.toMatchObject(missing);
  });

  it("hides comments with what they're on", async () => {
    const n = await team.notes.create(maria, { title: "Secret", isPrivate: true });
    const c = await team.notes.comment(maria, n.id, "Mine");
    for (const run of [() => team.comments.edit(james, c.id, "x"), () => team.comments.remove(james, c.id), () => team.comments.resolve(james, c.id, true)]) await expect(run()).rejects.toMatchObject(missing);
    const t = await team.tasks.create(james, { title: "Paint" });
    const on = await team.tasks.comment(lena, t.id, "Which colour?");
    await team.tasks.comment(james, t.id, "Blue", on.id);
    await team.comments.resolve(james, on.id, true);
    expect((await team.tasks.get(maria, t.id)).history.filter((x) => x.type === "comment").map((x) => (x.row as { parentId: string | null }).parentId)).toEqual([null, on.id]);
  });

  it("keeps a comment with its words through edits and an earlier version coming back", async () => {
    const n = await team.notes.create(maria, { title: "Plan", text: "Intro.\nWe paint it blue.\nEnd." });
    const doc = new Y.Doc();
    const pull = async () => Y.applyUpdate(doc, (await team.notes.pull(maria, n.id, 0)).update!);
    const edit = async (run: (t: Y.Text) => void) => {
      const before = Y.encodeStateVector(doc);
      run(doc.getText("body"));
      await team.notes.push(maria, n.id, Y.encodeStateAsUpdate(doc, before));
    };
    await pull();
    const text = doc.getText("body");
    const at = text.toString().indexOf("blue");
    const c = await team.notes.comment(lena, n.id, "Why?", { anchor: makeAnchor(text, at, at + 4) });
    await expect(team.notes.comment(lena, n.id, "Why?", { anchor: { runs: "x" } })).rejects.toMatchObject({ code: "invalid" });
    expect((await team.notes.get(maria, n.id)).note.text).toBe("Intro.\nWe paint it blue.\nEnd.");
    await edit((t) => t.insert(0, "# Title\n\n"));
    expect(await team.notes.detached(maria, n.id)).toEqual([]);
    const [version] = await team.notes.versions(maria, n.id);
    await team.notes.restore(maria, n.id, version!.id);
    expect((await team.notes.get(maria, n.id)).note.text).toBe("Intro.\nWe paint it blue.\nEnd.");
    expect(await team.notes.detached(maria, n.id)).toEqual([]);
    await pull();
    await edit((t) => t.delete(t.toString().indexOf("blue"), 4));
    expect(await team.notes.detached(lena, n.id)).toEqual([c.id]);
    await expect(team.notes.detached(other, n.id)).rejects.toMatchObject(missing);
  });

  it("gives a note an icon and a cover, and leaves others as they were", async () => {
    const plain = await team.notes.create(maria, { title: "Plain" });
    expect([plain.icon, plain.cover]).toEqual([null, null]);
    const n = await team.notes.create(maria, { title: "Garden" });
    await team.notes.setLook(james, n.id, { icon: "🌿", cover: "tone:moss" });
    await expect(team.notes.setLook(lena, n.id, { icon: "🌿" })).rejects.toThrow();
    await expect(team.notes.setLook(maria, n.id, { icon: "leaf" })).rejects.toMatchObject({ code: "invalid" });
    await expect(team.notes.setLook(maria, n.id, { cover: "https://x.test/a.png" })).rejects.toMatchObject({ code: "invalid" });
    const child = await team.notes.create(maria, { title: "Beds", parentId: n.id });
    expect((await team.notes.list(lena)).find((x) => x.id === n.id)).toMatchObject({ icon: "🌿" });
    expect((await team.notes.get(lena, child.id)).path).toMatchObject([{ title: "Garden", icon: "🌿" }]);
    expect((await team.search(lena, "Garden")).find((x) => x.id === n.id)).toMatchObject({ icon: "🌿" });
    expect(await team.notes.duplicate(james, n.id)).toMatchObject({ icon: "🌿", cover: "tone:moss" });
    await team.notes.setLook(maria, n.id, { icon: null });
    expect((await team.notes.get(maria, n.id)).note).toMatchObject({ icon: null, cover: "tone:moss" });
  });

  it("takes a picture for a cover only from who can see it, and only a picture", async () => {
    const n = await team.notes.create(maria, { title: "Trip" });
    const { file: own } = await team.files.upload(james, { name: "a.png", bytes: PNG, home: "private" });
    const { file: words } = await team.files.upload(maria, { name: "a.txt", bytes: Buffer.from("hello") });
    await expect(team.notes.setLook(maria, n.id, { cover: `file:${own.id}` })).rejects.toMatchObject(missing);
    await expect(team.notes.setLook(maria, n.id, { cover: `file:${words.id}` })).rejects.toMatchObject({ code: "invalid" });
    await team.notes.setLook(james, n.id, { cover: `file:${own.id}` });
    expect((await team.notes.get(maria, n.id)).note.cover).toBe(`file:${own.id}`);
  });
});
