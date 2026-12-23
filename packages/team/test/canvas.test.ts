import { AccessDenied } from "@platform/auth";
import { afterAll, describe, expect, it } from "vitest";
import * as Y from "yjs";
import { addItem, CANVAS_LIMITS, canvasText, changeItem, itemsOf, readItems, removeItems, setItemText, LOCAL } from "../src/canvas";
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

  it("has room for only so much", async () => {
    const c = await team.canvases.create(maria, { title: "Full" });
    const many = (n: number) => (d: Y.Doc) => d.transact(() => Array.from({ length: n }, (_, i) => itemsOf(d).set(`i${i}`, new Y.Map([["type", "box"]]))));
    await expect(draw(maria, c.id, many(CANVAS_LIMITS.items + 1))).rejects.toThrow("full");
    await draw(maria, c.id, many(CANVAS_LIMITS.items));
  });
});
