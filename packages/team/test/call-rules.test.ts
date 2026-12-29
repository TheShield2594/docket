import { describe, expect, it } from "vitest";
import { canActOn, entryOf, isHost, nextHost, type CallFacts, type CallState } from "../src/call-rules";
import { CALL_TEXT, decodeTalk, encodeTalk } from "../src/call-talk";

const call = (more: Partial<CallFacts> = {}): CallFacts => ({ startedBy: "ada", hostId: null, ownerId: null, lobby: false, locked: false, ...more });
const STATES: (CallState | null)[] = [null, "waiting", "admitted", "denied", "removed"];

describe("who runs a call", () => {
  it("is whoever started it, was handed it, or made the event", () => {
    const c = call({ hostId: "bo", ownerId: "cy" });
    expect(["ada", "bo", "cy", "dee"].map((id) => isHost(c, id))).toEqual([true, true, true, false]);
    expect(isHost(call(), "")).toBe(false);
  });
  it("lets only hosts act, and never on each other or themselves", () => {
    const c = call({ hostId: "bo" });
    expect(canActOn(c, "ada", "dee")).toBe(true);
    expect(canActOn(c, "bo", "dee")).toBe(true);
    for (const [a, b] of [["dee", "eve"], ["dee", "ada"], ["dee", "dee"], ["ada", "bo"], ["bo", "ada"], ["ada", "ada"]]) expect(canActOn(c, a!, b!)).toBe(false);
  });
  it("passes to whoever has been there longest, only when no host is", () => {
    expect(nextHost(call(), ["dee", "eve"])).toBe("dee");
    expect(nextHost(call(), ["dee", "ada"])).toBeNull();
    expect(nextHost(call({ hostId: "eve" }), ["dee", "eve"])).toBeNull();
    expect(nextHost(call(), [])).toBeNull();
  });
});

describe("coming to a call", () => {
  const entries = (c: CallFacts, id = "dee") => STATES.map((x) => entryOf(c, id, x));
  it("is open unless a host said otherwise", () => {
    expect(entries(call())).toEqual(["in", "in", "in", "refused", "refused"]);
  });
  it("means waiting when people are let in one by one", () => {
    expect(entries(call({ lobby: true }))).toEqual(["wait", "wait", "in", "refused", "refused"]);
  });
  it("isn't possible once it's locked, except for who was in already and wasn't removed", () => {
    expect(entries(call({ locked: true }))).toEqual(["locked", "wait", "in", "refused", "refused"]);
    expect(entries(call({ locked: true, lobby: true }))).toEqual(["locked", "wait", "in", "refused", "refused"]);
  });
  it("is always possible for a host", () => {
    expect(entries(call({ locked: true, lobby: true }), "ada")).toEqual(["in", "in", "in", "in", "in"]);
  });
});

describe("what browsers in a call tell each other", () => {
  const raw = (x: unknown) => new TextEncoder().encode(typeof x === "string" ? x : JSON.stringify(x));
  it("arrives as it was sent", () => {
    for (const t of [{ type: "say", text: "Hé <b>" }, { type: "react", emoji: "👏" }, { type: "hand", up: true }] as const) expect(decodeTalk(encodeTalk(t))).toEqual(t);
  });
  it("is dropped when it's anything else", () => {
    for (const x of ["", "{", "null", "[]", { type: "say" }, { type: "say", text: " " }, { type: "say", text: "x".repeat(CALL_TEXT + 1) }, { type: "react", emoji: "<img>" }, { type: "hand", up: "yes" }, { type: "mute" }]) expect(decodeTalk(raw(x))).toBeNull();
    expect(decodeTalk(new Uint8Array([0xff, 0xfe]))).toBeNull();
    expect(decodeTalk(raw({ type: "hand", up: true, pad: "x".repeat(9000) }))).toBeNull();
    // A name in it is ignored: the call server says who it's from.
    expect(decodeTalk(raw({ type: "say", text: "hi", from: "ada" }))).toEqual({ type: "say", text: "hi" });
  });
});
