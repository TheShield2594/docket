import { describe, expect, it } from "vitest";
import { diffText, type Piece } from "../src/diff";

const side = (p: Piece[], not: "added" | "removed") => p.filter((x) => x.type !== not).map((x) => x.text).join("");

describe("diffText", () => {
  it("shows words that changed inside a line, and whole lines otherwise", () => {
    expect(diffText("one\nthe quick fox jumps\nend", "one\nthe slow fox jumps\nend")).toEqual([
      { type: "same", text: "one\nthe " },
      { type: "removed", text: "quick" },
      { type: "added", text: "slow" },
      { type: "same", text: " fox jumps\nend" },
    ]);
    expect(diffText("a\nb\n", "a\nx y z\nb\n")).toEqual([{ type: "same", text: "a\n" }, { type: "added", text: "x y z\n" }, { type: "same", text: "b\n" }]);
    expect(diffText("same", "same")).toEqual([{ type: "same", text: "same" }]);
    expect(diffText("", "")).toEqual([]);
    expect(diffText("", "new")).toEqual([{ type: "added", text: "new" }]);
  });

  it("always adds up to both texts", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % n;
    const text = () => Array.from({ length: rnd(40) }, () => ["a", "b", "word", " ", "\n", "é", "👍", "\n\n", ", "][rnd(9)]).join("");
    for (let i = 0; i < 400; i++) {
      const [a, b] = [text(), text()];
      const d = diffText(a, b);
      expect(side(d, "added")).toBe(a);
      expect(side(d, "removed")).toBe(b);
    }
  });

  it("stays quick for long texts with nothing in common", () => {
    const long = (w: string) => Array.from({ length: 20_000 }, (_, i) => `${w}${i}`).join("\n");
    const [a, b] = [long("x"), long("y")];
    const start = performance.now();
    const d = diffText(a, b);
    expect(performance.now() - start).toBeLessThan(4000);
    expect(side(d, "added")).toBe(a);
    expect(side(d, "removed")).toBe(b);
  });
});
