import type { CanvasItem } from "@platform/team/canvas";
import { describe, expect, it } from "vitest";
import { around, attach, boundsOf, edge, overlaps, simplify, wrap } from "../lib/canvas-geometry";

const ten = (t: string) => t.length * 10;
const item = (o: Partial<CanvasItem>): CanvasItem => ({ id: "i", type: "box", x: 0, y: 0, w: 100, h: 60, z: 0, text: "", points: [], from: null, to: null, kind: "", ref: "", ...o });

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
