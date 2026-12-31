import { isEmoji, REACTIONS } from "@platform/team/model";
import { describe, expect, it } from "vitest";
import { findEmoji, loadEmoji, withRecent } from "../lib/emoji";

const first = async (q: string) => findEmoji(await loadEmoji(), q).slice(0, 8).map((e) => e.emoji);

describe("emoji", () => {
  it("only offers what can be a reaction", async () => {
    const all = (await loadEmoji()).flatMap((g) => g.emoji.map((e) => e.emoji));
    expect(all.length).toBeGreaterThan(1800);
    expect(new Set(all).size).toBe(all.length);
    expect(all.filter((e) => !isEmoji(e))).toEqual([]);
    for (const e of REACTIONS) expect(all).toContain(e);
  });

  it("finds them by name and by what they mean", async () => {
    expect(await first("rocket")).toContain("🚀");
    expect((await first("rocket"))[0]).toBe("🚀");
    expect(await first(":thumbs_up:")).toEqual(["👍"]);
    expect(await first("Red heart")).toContain("❤️");
    expect(await first("zzzqqq")).toEqual([]);
    expect(await first("  ")).toEqual([]);
  });

  it("puts what was used last first", () => {
    expect(withRecent([], 3)).toEqual(["👍", "❤️", "🎉"]);
    expect(withRecent(["🚀", "❤️"], 3)).toEqual(["🚀", "❤️", "👍"]);
  });
});
