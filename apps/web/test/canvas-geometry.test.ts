import { PLAIN, type CanvasItem } from "@platform/team/canvas";
import { describe, expect, it } from "vitest";
import { around, arrowPath, attach, boundsOf, caught, edge, frameOf, moversOf, overlaps, pictureSize, resized, simplify, snap, withGroups, wrap } from "../lib/canvas-geometry";

const ten = (t: string) => t.length * 10;
const item = (o: Partial<CanvasItem>): CanvasItem => ({ ...PLAIN, id: "i", type: "box", x: 0, y: 0, w: 100, h: 60, z: 0, ...o });

describe("canvas geometry", () => {
  it("wraps words, and splits one only when it has to", () => {
    expect(wrap("one two three", 70, ten)).toEqual(["one two", "three"]);
    expect(wrap("a\n\nb", 70, ten)).toEqual(["a", "", "b"]);
    expect(wrap("go unbelievable", 50, ten)).toEqual(["go", "unbel", "ievab", "le"]);
    expect(wrap("wide", 5, ten)).toEqual(["w", "i", "d", "e"]);
  });
  it("grows a box to fit its words", () => {
    expect(boundsOf(item({ text: "aaaa ".repeat(8) }), ten).h).toBe(180);
    expect(boundsOf(item({ type: "arrow", x: 50, y: 50, w: -30, h: 10 }), ten)).toEqual({ x: 20, y: 50, w: 30, h: 10 });
  });
  it("keeps an arrow on the edge of what it's attached to, wherever that goes", () => {
    const a = item({ id: "a" });
    const b = item({ id: "b", x: 300 });
    const arrow = item({ id: "r", type: "arrow", from: "a", to: "b", w: 1, h: 1 });
    const all = new Map([a, b].map((i) => [i.id, i]));
    expect(attach(arrow, (id) => all.get(id), ten)).toMatchObject({ x: 106, y: 30, w: 188, h: 0 });
    all.set("b", { ...b, x: 0, y: 200 });
    expect(attach(arrow, (id) => all.get(id), ten)).toMatchObject({ x: 50, y: 66, w: 0, h: 128 });
    all.delete("b");
    expect(attach({ ...arrow, x: 0, y: 30, w: 400, h: 0 }, (id) => all.get(id), ten)).toMatchObject({ x: 106, w: 294 });
    expect(edge({ x: 0, y: 0, w: 100, h: 60 }, { x: 50, y: 40 }, false)).toEqual({ x: 50, y: 30 });
  });
  it("finds what's around and in a rectangle", () => {
    expect(around([])).toBeNull();
    expect(around([{ x: 0, y: 0, w: 10, h: 10 }, { x: 20, y: -5, w: 5, h: 5 }], 1)).toEqual({ x: -1, y: -6, w: 27, h: 17 });
    expect(overlaps({ x: 0, y: 0, w: 10, h: 10 }, { x: 10, y: 0, w: 5, h: 5 })).toBe(false);
  });
  it("drops points a line doesn't need", () => {
    expect(simplify([0, 1, 2, 3, 4].map((x) => ({ x, y: 0 })))).toHaveLength(2);
    expect(simplify([{ x: 0, y: 0 }, { x: 5, y: 9 }, { x: 10, y: 0 }])).toHaveLength(3);
  });
});

describe("lining things up", () => {
  const near = { slack: 6, guides: true, grid: null };
  const box = { x: 0, y: 0, w: 100, h: 60 };
  it("moves to the nearest edge or middle within reach, and says what it lined up with", () => {
    const s = snap({ x: 103, y: 200, w: 40, h: 40 }, [box], near);
    expect(s).toEqual({ x: -3, y: 0, guides: [{ axis: "x", at: 100, from: 0, to: 240 }] });
    // The middles, both ways.
    expect(snap({ x: 32, y: 8, w: 40, h: 40 }, [box], near)).toMatchObject({ x: -2, y: 2 });
    expect(snap({ x: 110, y: 200, w: 40, h: 40 }, [box], near)).toEqual({ x: 0, y: 0, guides: [] });
    // The closest of several.
    expect(snap({ x: 103, y: 200, w: 40, h: 40 }, [box, { x: 104, y: 400, w: 10, h: 10 }], near).x).toBe(1);
  });
  it("keeps to the grid where nothing is near, and only when asked", () => {
    expect(snap({ x: 208, y: 212, w: 40, h: 40 }, [], { ...near, grid: 20 })).toEqual({ x: -8, y: 8, guides: [] });
    expect(snap({ x: 103, y: 212, w: 40, h: 40 }, [box], { ...near, grid: 20 })).toMatchObject({ x: -3, y: 8 });
    expect(snap({ x: 103, y: 212, w: 40, h: 40 }, [box], { slack: 6, guides: false, grid: null })).toEqual({ x: 0, y: 0, guides: [] });
  });
  it("only moves the dragged corner when changing a size", () => {
    expect(snap({ x: 3, y: 200, w: 94, h: 33 }, [box], { ...near, grid: 20, end: true })).toMatchObject({ x: 3, y: 7, guides: [{ axis: "x", at: 100 }] });
  });
  it("keeps a picture's shape, and nothing smaller than can be taken hold of", () => {
    const pic = item({ type: "image", ref: "img_1", w: 200, h: 100 });
    expect(resized(pic, { x: 100, y: 3 })).toEqual({ w: 300, h: 150 });
    expect(resized(pic, { x: 100, y: 3 }, true)).toEqual({ w: 300, h: 103 });
    expect(resized(pic, { x: -900, y: 0 })).toEqual({ w: 80, h: 40 });
    expect(resized(item({}), { x: -900, y: -900 })).toEqual({ w: 40, h: 20 });
    expect(pictureSize(4000, 2000)).toEqual({ w: 480, h: 240 });
    expect(pictureSize(30, 40)).toEqual({ w: 30, h: 40 });
    expect(pictureSize(4800, 60)).toEqual({ w: 480, h: 6 });
    // One that's small already isn't made bigger by taking hold of it.
    expect(resized(item({ type: "image", w: 30, h: 10 }), { x: 0, y: 0 })).toEqual({ w: 30, h: 10 });
  });
  it("brings along what's grouped with something in a frame", () => {
    const all = [item({ id: "f", type: "frame", w: 200, h: 200 }), item({ id: "in", x: 10, y: 10, w: 50, h: 50, group: "g" }), item({ id: "out", x: 400, group: "g" }), item({ id: "held", x: 600, group: "g", locked: true })];
    expect(moversOf(["f"], all, ten).sort()).toEqual(["f", "in", "out"]);
  });
});

describe("frames and groups", () => {
  const big = item({ id: "big", type: "frame", w: 1000, h: 1000 });
  const small = item({ id: "small", type: "frame", x: 100, y: 100, w: 300, h: 300 });
  const a = item({ id: "a", x: 150, y: 150 });
  const edgeOn = item({ id: "edge", x: 340, y: 150 });
  const out = item({ id: "out", x: 2000 });
  const all = [big, small, a, edgeOn, out];
  it("has whatever has its middle in it, in the smallest one", () => {
    expect(all.map((i) => frameOf(i, all, ten)?.id ?? null)).toEqual([null, "big", "small", "small", null]);
    expect(frameOf(item({ id: "e", x: 351, y: 150 }), all, ten)?.id).toBe("big");
    // Two of the same size are never each inside the other.
    const twins = [item({ id: "1", type: "frame" }), item({ id: "2", type: "frame" })];
    expect(twins.map((i) => frameOf(i, twins, ten))).toEqual([null, null]);
  });
  it("move with everything in them, at any depth", () => {
    expect(moversOf(["small"], all, ten).sort()).toEqual(["a", "edge", "small"]);
    expect(moversOf(["big"], all, ten).sort()).toEqual(["a", "big", "edge", "small"]);
    const locked = all.map((i) => (i.id === "small" || i.id === "a" ? { ...i, locked: true } : i));
    expect(moversOf(["small", "a", "out"], locked, ten)).toEqual(["out"]);
    expect(moversOf(["big"], locked, ten)).toContain("a");
  });
  it("leave an arrow attached to what's outside", () => {
    const arrow = (to: string) => item({ id: "r", type: "arrow", x: 200, y: 200, w: 10, h: 10, from: "a", to });
    expect(moversOf(["small"], [...all, arrow("out")], ten)).not.toContain("r");
    expect(moversOf(["small"], [...all, arrow("edge")], ten)).toContain("r");
    expect(moversOf(["r"], [...all, arrow("out")], ten)).toEqual(["r"]);
  });
  it("are chosen only when they're wholly caught, unlike what's in them", () => {
    const area = { x: 90, y: 90, w: 200, h: 200 };
    expect(all.filter((i) => caught(i, area, ten)).map((i) => i.id)).toEqual(["a"]);
    expect(caught(small, { x: 90, y: 90, w: 400, h: 400 }, ten)).toBe(true);
  });
  it("chooses a group together", () => {
    const g = [item({ id: "1", group: "g" }), item({ id: "2", group: "g" }), item({ id: "3" }), item({ id: "4", group: "h" })];
    expect(withGroups(["1", "3"], g).sort()).toEqual(["1", "2", "3"]);
    expect(withGroups(["3"], g)).toEqual(["3"]);
  });
});

describe("arrows", () => {
  it("go straight unless they say otherwise, with heads that follow the line", () => {
    const at = { x: 0, y: 0, w: 100, h: 40 };
    expect(arrowPath({ ...at, route: null })).toEqual({ d: "M0,0L100,40", middle: { x: 50, y: 20 }, intoEnd: { x: 0, y: 0 }, intoStart: { x: 100, y: 40 } });
    expect(arrowPath({ ...at, route: "elbow" })).toMatchObject({ d: "M0,0L50,0L50,40L100,40", intoEnd: { x: 50, y: 40 }, intoStart: { x: 50, y: 0 } });
    expect(arrowPath({ ...at, h: 200, route: "curve" }).d).toBe("M0,0C0,100 100,100 100,200");
    expect(arrowPath({ ...at, h: 0, route: "elbow" }).d).toBe("M0,0L100,0");
  });
});
