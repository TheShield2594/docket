import { describe, expect, it } from "vitest";
import * as Y from "yjs";
import { ANCHOR_TEXT, findAnchor, makeAnchor, readAnchor } from "../src/note-anchor";
import { readCover, readIcon } from "../src/note-look";

const note = (text: string) => {
  const doc = new Y.Doc();
  doc.getText("body").insert(0, text);
  return { doc, text: doc.getText("body") };
};
/** An anchor on some words, and what it covers whenever it's asked. */
function on(text: Y.Text, words: string) {
  const at = text.toString().indexOf(words);
  const anchor = readAnchor(JSON.parse(JSON.stringify(makeAnchor(text, at, at + words.length))))!;
  return () => {
    const span = findAnchor(text, anchor);
    return span && text.toString().slice(span.from, span.to);
  };
}

describe("comments on a part of a note", () => {
  it("stay with it when things around it change", () => {
    const { text } = note("One. The budget is ten. End.");
    const now = on(text, "The budget is ten.");
    text.insert(0, "# New heading\n\n");
    text.insert(text.length, " More.");
    expect(now()).toBe("The budget is ten.");
    text.delete(0, 5);
    expect(now()).toBe("The budget is ten.");
    // Written right before or after isn't part of it. In the middle is.
    const at = text.toString().indexOf("The budget");
    text.insert(at, "So: ");
    text.insert(text.toString().indexOf("ten.") + 4, "!!");
    text.insert(text.toString().indexOf("is ten"), "for food ");
    expect(now()).toBe("The budget for food is ten.");
    text.delete(text.toString().indexOf("The budget"), 11);
    expect(now()).toBe("for food is ten.".slice(9));
  });

  it("come loose once all of it is gone, whatever is written in its place", () => {
    const { text } = note("Keep this. Lose this. Keep that.");
    const now = on(text, "Lose this.");
    const at = text.toString().indexOf("Lose");
    text.insert(at + 4, " NEW");
    text.delete(at, 4);
    text.delete(text.toString().indexOf(" this. Keep that") + 1, 5);
    expect(text.toString()).toBe("Keep this.  NEW  Keep that.");
    expect(now()).toBeNull();
    text.insert(at, "Lose this.");
    expect(now()).toBeNull();
  });

  it("merge with what others wrote meanwhile, and survive being saved as one", () => {
    const a = note("Alpha beta gamma");
    const b = new Y.Doc();
    Y.applyUpdate(b, Y.encodeStateAsUpdate(a.doc));
    a.text.insert(6, "better ");
    const now = on(a.text, "better beta");
    b.getText("body").insert(0, "Intro. ");
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b));
    expect(now()).toBe("better beta");
    const at = a.text.toString().indexOf("better");
    const anchor = makeAnchor(a.text, at, at + 11)!;
    expect(anchor.runs).toHaveLength(2);
    const again = new Y.Doc();
    Y.applyUpdate(again, Y.encodeStateAsUpdate(a.doc));
    expect(findAnchor(again.getText("body"), anchor)).toEqual({ from: at, to: at + 11 });
  });

  it("are about words, not space, and not a whole note", () => {
    const { text } = note(`  a  \n\n${"x".repeat(ANCHOR_TEXT + 1)}`);
    expect(makeAnchor(text, 0, 5)).toMatchObject({ quote: "a" });
    expect(makeAnchor(text, 3, 6)).toBeNull();
    expect(makeAnchor(text, 0, text.length)).toBeNull();
  });

  it("takes nothing else from a browser", () => {
    const good = { runs: [[1, 2, 3]], quote: "abc" };
    expect(readAnchor({ ...good, more: 1 })).toEqual(good);
    for (const bad of [null, "x", {}, { ...good, quote: " " }, { ...good, quote: "x".repeat(ANCHOR_TEXT + 1) }, { ...good, runs: [] }, { ...good, runs: [[1, 2]] }, { ...good, runs: [[1, 2, 0]] }, { ...good, runs: [[1, -2, 3]] }, { ...good, runs: [[1, 2, 1e9]] }, { ...good, runs: [["1", 2, 3]] }]) expect(readAnchor(bad)).toBeNull();
  });
});

describe("icons and covers", () => {
  it("takes one emoji, however many characters it's made of", () => {
    for (const x of ["🌿", "👩‍👩‍👧", "🇸🇪", "👍🏽", "❤️", "1️⃣", " 📌 "]) expect(readIcon(x)).toBe(x.trim());
    for (const x of ["", "a", "1", "🌿🌿", "🌿a", "<b>", "🇸"]) expect(readIcon(x)).toBeNull();
  });
  it("takes a colour it knows or a file", () => {
    expect(readCover("tone:moss")).toEqual({ type: "tone", tone: "moss" });
    expect(readCover("file:fil_1")).toEqual({ type: "file", id: "fil_1" });
    for (const x of [null, "", "tone:loud", "https://x.test/a.png", "file:a/b"]) expect(readCover(x)).toBeNull();
  });
});
