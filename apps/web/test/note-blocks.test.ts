import { Text } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { tableAround, toggleBody } from "../app/(platform)/notes/[noteId]/blocks";

const doc = (s: string) => Text.of(s.split("\n"));

describe("tables in the editor", () => {
  it("finds the table a line is in", () => {
    const d = doc("a | b\n\n| x | y |\n|---|---|\n| 1 | 2 |\nend");
    expect(tableAround(d, 5)).toEqual({ first: 3, last: 5 });
    expect(tableAround(d, 3)).toEqual({ first: 3, last: 5 });
    expect(tableAround(d, 1)).toBeNull();
    expect(tableAround(d, 6)).toBeNull();
  });
});

describe("toggles in the editor", () => {
  it("closes what's in one, and no more", () => {
    const s = "> [!toggle] A\n> one\n> > [!toggle] B\n> > two\n> three\nafter\n> [!toggle] C";
    const d = doc(s);
    const hidden = (n: number) => {
      const r = toggleBody(d, n);
      return r && s.slice(r.from, r.to);
    };
    expect(hidden(1)).toBe("\n> one\n> > [!toggle] B\n> > two\n> three");
    expect(hidden(3)).toBe("\n> > two");
    expect(hidden(2)).toBeNull();
    expect(hidden(7)).toBeNull();
  });
});
