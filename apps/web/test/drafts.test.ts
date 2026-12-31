import { describe, expect, it } from "vitest";
import { draftKey, keepDraft, loadDraft } from "../lib/drafts";

function memory(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), key: (i) => [...m.keys()][i] ?? null, clear: () => m.clear(), get length() { return m.size; } };
}
const DAY = 86_400_000;

describe("drafts", () => {
  it("keeps one for each person and place, until it's emptied", () => {
    const s = memory();
    const [a, b, c] = [draftKey("u1", "c1"), draftKey("u2", "c1"), draftKey("u1", "c1", "m1")];
    keepDraft(a, "half written", s);
    keepDraft(c, "a reply", s);
    expect([loadDraft(a, s), loadDraft(b, s), loadDraft(c, s)]).toEqual(["half written", "", "a reply"]);
    keepDraft(a, "  ", s);
    expect([loadDraft(a, s), s.length]).toEqual(["", 1]);
  });

  it("forgets old ones and broken ones, and leaves everything else alone", () => {
    const s = memory();
    s.setItem("shortcuts", "off");
    s.setItem("draft:x", "{");
    keepDraft("draft:old", "old", s, 0);
    keepDraft("draft:new", "new", s, 20 * DAY);
    expect(loadDraft("draft:new", s, 31 * DAY)).toBe("new");
    expect([s.getItem("draft:old"), s.getItem("draft:x"), s.getItem("shortcuts")]).toEqual([null, null, "off"]);
  });

  it("carries on when nothing can be kept", () => {
    const no = { ...memory(), length: 0, setItem: () => { throw new Error("full"); } };
    expect(() => keepDraft("draft:a", "x", no)).not.toThrow();
  });

  it("carries on where even asking for the store isn't allowed", () => {
    const was = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("denied"); } });
    try {
      expect(loadDraft("draft:a")).toBe("");
      expect(() => keepDraft("draft:a", "x")).not.toThrow();
    } finally {
      if (was) Object.defineProperty(globalThis, "localStorage", was);
      else Reflect.deleteProperty(globalThis, "localStorage");
    }
  });
});
