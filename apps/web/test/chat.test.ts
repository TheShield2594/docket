import { describe, expect, it } from "vitest";
import { groupsFor, startTokens, toRaw, toVisible, withGroups } from "../components/mention-input";
import { whoTypes } from "../app/(platform)/chat/typing";

describe("calling a whole channel", () => {
  const tokens = withGroups(new Map([["Ann", "@[Ann](user:u1)"]]));
  it("works by typing it, and is read back the same", () => {
    const raw = "@[channel](group:channel) and @[Ann](user:u1), @[here](group:here)!";
    expect(toRaw("@channel and @Ann, @here!", tokens)).toBe(raw);
    expect(toVisible(raw).text).toBe("@channel and @Ann, @here!");
  });
  it("leaves addresses and longer words alone", () => {
    for (const x of ["write to ann@here.org", "@heresy", "@channels"]) expect(toRaw(x, tokens)).toBe(x);
    expect(toRaw("@here", new Map())).toBe("@here");
  });
  it("offers what fits", () => {
    expect(groupsFor("")).toEqual(["channel", "here"]);
    expect(groupsFor("He")).toEqual(["here"]);
    expect(groupsFor("every")).toEqual(["channel"]);
    expect(groupsFor("ann")).toEqual([]);
  });
});

it("says who is typing", () => {
  expect(whoTypes([])).toBe("");
  expect(whoTypes(["Ann"])).toBe("Ann is typing…");
  expect(whoTypes(["Ann", "Bo"])).toBe("Ann and Bo are typing…");
  expect(whoTypes(["Ann", "Bo", "Cy"])).toBe("Ann, Bo and Cy are typing…");
  expect(whoTypes(["Ann", "Bo", "Cy", "Di"])).toBe("Several people are typing…");
});

it("doesn't take someone called channel for the channel", () => {
  const raw = "@[channel](user:u1) and @[channel](group:channel)";
  const { text, tokens } = toVisible(raw, startTokens(true));
  expect(text).toBe("@channel (2) and @channel");
  expect(toRaw(text, tokens)).toBe(raw);
});

it("leaves a name that was only typed alone beside someone called that", () => {
  const ann = "@[Ann](user:u1)";
  const tokens = startTokens(true);
  const since = "the label is @Ann";
  const { text } = toVisible(`Hi ${ann}`, tokens, since);
  expect(toRaw(`${text}\n\n${since}`, tokens)).toBe(`Hi ${ann}\n\n${since}`);
  // And once it's read back from a draft.
  const again = toVisible(`Hi ${ann}\n\n${since}`);
  expect(toRaw(again.text, again.tokens)).toBe(`Hi ${ann}\n\n${since}`);
});
