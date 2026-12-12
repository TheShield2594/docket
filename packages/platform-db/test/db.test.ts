import { describe, expect, it } from "vitest";
import { connect, runMigrations } from "../src";

describe("platform db", () => {
  it("only accepts postgres URLs", () => {
    expect(() => connect({ url: "mysql://x" })).toThrow(/postgres/);
  });

  it("creates a pool without connecting until used", async () => {
    const h = connect({ url: "postgres://u:p@127.0.0.1:1/none", max: 1 });
    expect(h.pool.options.max).toBe(1);
    await h.close();
  });

  it("refuses module IDs that could name an unexpected table", async () => {
    const h = connect({ url: "postgres://u:p@127.0.0.1:1/none" });
    await expect(runMigrations(h.db, [{ moduleId: "x; drop", folder: "/nowhere" }])).rejects.toThrow(/isn't valid/);
    await h.close();
  });
});
