import { describe, expect, it } from "vitest";
import { groupsFor, toRaw, toVisible, withGroups } from "../components/mention-input";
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
