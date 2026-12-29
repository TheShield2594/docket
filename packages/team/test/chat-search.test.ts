import { describe, expect, it } from "vitest";
import { isEmptySearch, parseChatSearch } from "../src/chat-search";

const parse = (q: string) => parseChatSearch(q, "2026-03-10");
const none = { from: [], in: [], hasFile: false, hasLink: false, isThread: false, words: [] as string[] };

describe("searching in chat", () => {
  it("reads every operator, and leaves the words", () => {
    expect(parse('from:ada in:#front-desk before:2026-03-05 after:yesterday has:file has:link is:thread spare "blue key"')).toEqual({ from: ["ada"], in: ["front-desk"], before: "2026-03-05", after: "2026-03-09", hasFile: true, hasLink: true, isThread: true, words: ["spare", "blue key"] });
    expect(parse("FROM:@Ada Has:Files IS:Thread")).toEqual({ ...none, from: ["Ada"], hasFile: true, isThread: true });
    expect(parse('in:"Maria Santos" from:me').in).toEqual(["Maria Santos"]);
  });
  it("keeps what isn't an operator as it was typed", () => {
    expect(parse('lease  "exact words" note: call')).toEqual({ ...none, words: ["lease", "exact words", "note:", "call"] });
    for (const q of ["lease", "has:cheese", "before:soon", "before:2026-02-30", "is:late", "from:", "in:#", "https://example.org/a"]) expect(parse(q)).toEqual({ ...none, words: [q] });
    expect(parse("from:ada before:soon")).toEqual({ ...none, from: ["ada"], words: ["before:soon"] });
  });
  it("takes the narrower of two days", () => {
    expect(parse("after:2026-01-01 after:2026-02-01 before:today before:2026-03-01")).toMatchObject({ after: "2026-02-01", before: "2026-03-01" });
  });
  it("knows when there's nothing to look for", () => {
    expect(isEmptySearch(parse("  "))).toBe(true);
    for (const q of ["x", "from:me", "in:a", "has:link", "has:file", "is:thread", "after:today", "before:today"]) expect(isEmptySearch(parse(q))).toBe(false);
  });
});
