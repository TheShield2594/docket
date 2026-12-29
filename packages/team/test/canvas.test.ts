import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import { eq } from "drizzle-orm";
import * as Y from "yjs";
import { addItem, addItems, CANVAS_LIMITS, canvasText, changeItem, hasLook, itemsOf, PLAIN, readItems, removeItems, setItemText, LOCAL } from "../src/canvas";
import { CANVAS_TEMPLATES, templateItems, type TemplateName } from "../src/canvas-templates";
import { canvasImages } from "../src/server/db/schema";
import { setup, type Setup } from "./helpers";

const copy = (doc: Y.Doc) => {
  const d = new Y.Doc();
  Y.applyUpdate(d, Y.encodeStateAsUpdate(doc));
  return d;
};
const merge = (a: Y.Doc, b: Y.Doc) => {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b));
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a));
};

describe("what's on a canvas", () => {
  it("merges two people's changes to the same thing", () => {
    const a = new Y.Doc();
    addItem(a, "one", { type: "box", x: 0, y: 0, w: 100, h: 50, text: "Plan" });
    const b = copy(a);
    changeItem(a, "one", { x: 300 });
    setItemText(a, "one", "Plan for May");
    setItemText(b, "one", "The Plan");
    changeItem(b, "one", { w: 200 });
    addItem(b, "two", { type: "text", x: 5, y: 5 });
    merge(a, b);
    expect(readItems(a)).toEqual(readItems(b));
    expect(readItems(a).find((i) => i.id === "one")).toMatchObject({ x: 300, w: 200, text: "The Plan for May" });
    expect(readItems(a)).toHaveLength(2);
  });

  it("undoes only this person's changes", () => {
    const a = new Y.Doc();
    addItem(a, "one", { type: "box", x: 0, y: 0 });
    const undo = new Y.UndoManager(itemsOf(a), { trackedOrigins: new Set([LOCAL]), captureTimeout: 0 });
    changeItem(a, "one", { x: 10 });
    setItemText(a, "one", "hi");
    const b = copy(a);
    addItem(b, "two", { type: "ellipse" });
    Y.applyUpdate(a, Y.encodeStateAsUpdate(b), "remote");
    undo.undo();
    expect(readItems(a).find((i) => i.id === "one")).toMatchObject({ x: 10, text: "" });
    undo.undo();
    expect(readItems(a).map((i) => [i.id, i.x])).toEqual(expect.arrayContaining([["one", 0], ["two", 0]]));
    removeItems(a, ["one", "two"]);
    undo.undo();
    expect(readItems(a)).toHaveLength(2);
  });

  it("leaves out what makes no sense, and keeps numbers within reason", () => {
    const d = new Y.Doc();
    const items = itemsOf(d) as Y.Map<unknown>;
    items.set("a", "not an item");
    const put = (id: string, o: object) => items.set(id, new Y.Map(Object.entries(o)));
    put("b", { type: "script" });
    put("c", { type: "card", kind: "task", ref: "../../x" });
    put("d", { type: "box", x: NaN, y: Infinity, w: -5, h: "9", z: 1e99, text: { a: 1 }, from: 7 });
    put("e", { type: "draw", points: ["x", 1, null, 2] });
    expect(readItems(d).map((i) => i.id).sort()).toEqual(["d", "e"]);
    expect(readItems(d).find((i) => i.id === "d")).toMatchObject({ x: 0, y: 0, w: 1, h: 1, z: 1_000_000, text: "", from: null });
    expect(readItems(d).find((i) => i.id === "e")!.points).toEqual([0, 1, 0, 2]);
  });

  it("reads down and across, with cards named only by their kind", () => {
    const d = new Y.Doc();
    addItem(d, "1", { type: "box", x: 200, y: 3, text: "second" });
    addItem(d, "2", { type: "text", x: 0, y: 0, text: "first" });
    addItem(d, "3", { type: "card", x: 0, y: 200, kind: "thread", ref: "thr_1" });
    addItem(d, "4", { type: "draw", x: 0, y: 100 });
    expect(canvasText(readItems(d))).toBe("first\nsecond\n@[mail](thread:thr_1)");
  });
});

describe("how things on it look", () => {
  it("reads a canvas from before there was a choice as it was", () => {
    // Written by hand, as it was then: nothing about looks, groups or locks.
    const d = new Y.Doc();
    const old = { box: { x: 1, y: 2, w: 160, h: 80, z: 1 }, arrow: { x: 0, y: 0, w: -40, h: 5, z: 2, from: "box" }, card: { x: 0, y: 0, z: 3, kind: "task", ref: "tsk_1" } };
    for (const [type, v] of Object.entries(old)) itemsOf(d).set(type, new Y.Map<unknown>(Object.entries({ type, ...v })));
    const plain = { fill: null, stroke: null, ink: null, strokeWidth: null, dash: null, opacity: null, route: null, heads: null, group: null, locked: false, hidden: false };
    expect(readItems(d)).toEqual([
      { ...PLAIN, ...plain, id: "box", type: "box", ...old.box },
      { ...PLAIN, ...plain, id: "arrow", type: "arrow", ...old.arrow },
      { ...PLAIN, ...plain, id: "card", type: "card", ...old.card, w: 1, h: 1 },
    ]);
  });
  it("takes only looks it knows", () => {
    const d = new Y.Doc();
    itemsOf(d).set("a", new Y.Map<unknown>(Object.entries({ type: "box", fill: "url(https://x.test)", stroke: "none", ink: "none", strokeWidth: 900, dash: "wavy", opacity: 0, locked: "yes", route: {}, group: 3 })));
    for (const ref of ["fle_1", "img_1/../x", "img_"]) itemsOf(d).set(ref, new Y.Map<unknown>(Object.entries({ type: "image", ref })));
    itemsOf(d).set("i", new Y.Map<unknown>(Object.entries({ type: "image", ref: "img_1" })));
    expect(readItems(d).map((i) => i.id)).toEqual(["a", "i"]);
    expect(readItems(d)[0]).toMatchObject({ fill: null, stroke: "none", ink: null, strokeWidth: 12, dash: null, opacity: 0.1, locked: false, route: null, group: null });
  });
  it("merges one person's colour with another's move, and can be taken back", () => {
    const a = new Y.Doc();
    addItem(a, "one", { type: "sticky", text: "Hi" });
    const b = copy(a);
    const undo = new Y.UndoManager(itemsOf(b), { trackedOrigins: new Set([LOCAL]) });
    changeItem(a, "one", { x: 50, locked: true });
    changeItem(b, "one", { fill: "blue", opacity: 0.5, group: "g" });
    merge(a, b);
    expect(readItems(a)).toEqual(readItems(b));
    expect(readItems(a)[0]).toMatchObject({ x: 50, locked: true, fill: "blue", opacity: 0.5, group: "g" });
    undo.undo();
    expect(readItems(b)[0]).toMatchObject({ x: 50, fill: null, opacity: null });
    changeItem(b, "one", { locked: false });
    expect(itemsOf(b).get("one")!.has("locked")).toBe(false);
  });
  it("keeps frames behind what's in them", () => {
    const d = new Y.Doc();
    addItem(d, "a", { type: "box" });
    addItem(d, "f", { type: "frame", text: "Ideas" });
    expect(readItems(d).map((i) => i.id)).toEqual(["f", "a"]);
    expect(canvasText(readItems(d))).toBe("Ideas");
    expect([hasLook("frame", "fill"), hasLook("text", "fill"), hasLook("box", "heads"), hasLook("image", "opacity")]).toEqual([true, false, false, true]);
  });
  it("starts from templates made of ordinary things", () => {
    for (const name of Object.keys(CANVAS_TEMPLATES) as TemplateName[]) {
      const d = new Y.Doc();
      let n = 0;
      const items = templateItems(name, () => `t${++n}`);
      addItems(d, items);
      const read = readItems(d);
      expect(read).toHaveLength(items.length);
      const ids = new Set(read.map((i) => i.id));
      for (const i of read) if (i.type === "arrow") expect([i.from, i.to].every((x) => ids.has(x!))).toBe(true);
    }
  });
});

const h = (await setup()) as Setup;

describe.skipIf(!h)("canvases", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const missing = { code: "not_found" };
  const draw = async (s: typeof maria, id: string, change: (d: Y.Doc) => void) => {
    const doc = new Y.Doc();
    const { update } = await team.canvases.pull(s, id, 0);
    if (update) Y.applyUpdate(doc, update);
    const before = Y.encodeStateVector(doc);
    change(doc);
    return team.canvases.push(s, id, Y.encodeStateAsUpdate(doc, before));
  };

  it("keeps edits from two people, and links and finds what's on it", async () => {
    const c = await team.canvases.create(maria, { title: "Launch map" });
    const t = await team.tasks.create(maria, { title: "Book the hall" });
    await Promise.all([draw(maria, c.id, (d) => addItem(d, "a", { type: "box", text: "Persimmon" })), draw(james, c.id, (d) => addItem(d, "b", { type: "card", kind: "task", ref: t.id }))]);
    const doc = new Y.Doc();
    Y.applyUpdate(doc, (await team.canvases.pull(lena, c.id, 0)).update!);
    expect(readItems(doc)).toHaveLength(2);
    expect((await team.search(lena, "persimmon")).map((r) => [r.kind, r.href])).toEqual([["canvas", `/canvas/${c.id}`]]);
    expect((await team.tasks.get(maria, t.id)).linked).toMatchObject([{ kind: "canvas", id: c.id, title: "Launch map" }]);
    await expect(draw(lena, c.id, () => {})).rejects.toThrow(AccessDenied);
  });

  it("never holds the title of what a card shows", async () => {
    const secret = await team.notes.create(maria, { title: "Redundancies", isPrivate: true });
    const c = await team.canvases.create(maria, { title: "Open board" });
    await draw(maria, c.id, (d) => addItem(d, "a", { type: "card", kind: "note", ref: secret.id }));
    const { canvas, linked } = await team.canvases.get(james, c.id).then(({ note, linked }) => ({ canvas: note, linked }));
    expect(linked).toEqual([]);
    expect(canvas.text).toBe(`@[note](note:${secret.id})`);
    expect(Buffer.from((await team.canvases.pull(james, c.id, 0)).update!).toString("latin1")).not.toContain("Redundancies");
    expect(await team.search(james, "redundancies")).toEqual([]);
    // Looked up for each reader.
    expect((await team.resolve(james, [{ kind: "note", id: secret.id }])).size).toBe(0);
    expect([...(await team.resolve(maria, [{ kind: "note", id: secret.id }])).values()].map((r) => r.title)).toEqual(["Redundancies"]);
  });

  it("can be private or shared, and is never taken for a note", async () => {
    const c = await team.canvases.create(maria, { title: "Mine", isPrivate: true });
    for (const s of [james, other]) await expect(team.canvases.get(s, c.id)).rejects.toMatchObject(missing);
    await expect(team.canvases.push(james, c.id, new Uint8Array([0, 0]))).rejects.toMatchObject(missing);
    await expect(team.notes.get(maria, c.id)).rejects.toMatchObject(missing);
    expect((await team.notes.list(maria)).map((n) => n.id)).not.toContain(c.id);
    const n = await team.notes.create(maria, { title: "A note" });
    await expect(team.canvases.get(maria, n.id)).rejects.toMatchObject(missing);
    await expect(team.canvases.remove(maria, n.id)).rejects.toMatchObject(missing);
    const dm = await team.chat.openDm(maria, [james.user.id]);
    await team.shares.share(maria, { kind: "canvas", id: c.id }, dm.id);
    expect(await team.canvases.get(james, c.id)).toMatchObject({ canChange: false });
    await expect(team.canvases.push(james, c.id, new Uint8Array([0, 0]))).rejects.toMatchObject({ code: "invalid" });
  });

  it("has images only for whoever can see it now", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const c = await team.canvases.create(maria, { title: "Pictures", isPrivate: true });
    const open = await team.canvases.create(maria, { title: "Other pictures" });
    const { id } = await team.files.addCanvasImage(maria, c.id, png);
    await draw(maria, c.id, (d) => addItem(d, "p", { type: "image", ref: id, w: 10, h: 10 }));
    expect(await team.files.canvasImage(maria, c.id, id)).toMatchObject({ mimeType: "image/png", size: png.length });
    // Knowing its ID, or being able to see another canvas, gets nobody in. Nor does putting it on theirs.
    for (const s of [james, lena, other, null]) await expect(team.files.canvasImage(s, c.id, id)).rejects.toThrow();
    await draw(james, open.id, (d) => addItem(d, "p", { type: "image", ref: id, w: 10, h: 10 }));
    for (const s of [james, maria]) await expect(team.files.canvasImage(s, open.id, id)).rejects.toMatchObject(missing);
    await expect(team.files.content(maria, id)).rejects.toMatchObject(missing);
    // Shared, it can be seen but not added to. Not shared any more, neither.
    const dm = await team.chat.openDm(maria, [james.user.id]);
    await team.shares.share(maria, { kind: "canvas", id: c.id }, dm.id);
    expect((await team.files.canvasImage(james, c.id, id)).mimeType).toBe("image/png");
    await expect(team.files.addCanvasImage(james, c.id, png)).rejects.toMatchObject({ code: "invalid" });
    await team.shares.unshare(maria, { kind: "canvas", id: c.id }, dm.id);
    await expect(team.files.canvasImage(james, c.id, id)).rejects.toMatchObject(missing);
    await team.canvases.setPrivate(maria, c.id, false);
    await team.files.canvasImage(lena, c.id, id);
    await expect(team.files.addCanvasImage(lena, c.id, png)).rejects.toThrow(AccessDenied);
    await team.canvases.setPrivate(maria, c.id, true);
    await expect(team.files.canvasImage(lena, c.id, id)).rejects.toMatchObject(missing);
    for (const bad of ["<svg xmlns='http://www.w3.org/2000/svg'/>", "%PDF-1.4", ""]) await expect(team.files.addCanvasImage(maria, c.id, Buffer.from(bad))).rejects.toMatchObject({ code: "invalid" });
  });

  it("keeps an image that's taken off for a while, and removes it from storage after that", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const c = await team.canvases.create(maria, { title: "Tidy" });
    const [on, off] = [await team.files.addCanvasImage(maria, c.id, png), await team.files.addCanvasImage(maria, c.id, png)];
    const key = (await team.files.canvasImage(maria, c.id, off.id)).storageKey;
    await draw(maria, c.id, (d) => [on, off].forEach((i, n) => addItem(d, `p${n}`, { type: "image", ref: i.id })));
    const since = async () => new Map((await h.db.select().from(canvasImages).where(eq(canvasImages.canvasId, c.id))).map((i) => [i.id, i.unusedSince]));
    expect([...(await since()).values()]).toEqual([null, null]);
    await draw(maria, c.id, (d) => removeItems(d, ["p1"]));
    expect((await since()).get(on.id)).toBeNull();
    expect((await since()).get(off.id)).toBeInstanceOf(Date);
    await team.files.tidy();
    expect((await since()).size).toBe(2);
    await h.db.update(canvasImages).set({ unusedSince: new Date(Date.now() - 31 * 86_400_000) }).where(eq(canvasImages.id, off.id));
    await team.files.tidy();
    expect([...(await since()).keys()]).toEqual([on.id]);
    expect(await h.storage.getObject(key)).toBeNull();
    // Deleted for good with its canvas.
    const kept = (await team.files.canvasImage(maria, c.id, on.id)).storageKey;
    await team.canvases.remove(maria, c.id);
    await expect(team.files.canvasImage(maria, c.id, on.id)).rejects.toMatchObject(missing);
    await team.canvases.sweep(new Date(Date.now() + 1000));
    await team.files.tidy();
    expect(await h.storage.getObject(kept)).toBeNull();
  });

  it("has room for only so much", async () => {
    const c = await team.canvases.create(maria, { title: "Full" });
    const many = (n: number) => (d: Y.Doc) => d.transact(() => Array.from({ length: n }, (_, i) => itemsOf(d).set(`i${i}`, new Y.Map([["type", "box"]]))));
    await expect(draw(maria, c.id, many(CANVAS_LIMITS.items + 1))).rejects.toThrow("full");
    await draw(maria, c.id, many(CANVAS_LIMITS.items));
  });
});
