import { afterAll, describe, expect, it } from "vitest";
import { createSharedLimits, forgetLimits, spam, tables } from "../src/server";
import { solveChallenge } from "../src/ui/solve";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("limits shared between servers", () => {
  afterAll(() => h.drop());
  let t = 1_800_000_000_000;
  // Each stands for a server of its own: they have nothing in common but the database.
  const [a, b] = [1, 2].map(() => createSharedLimits({ db: () => h.db, now: () => t }));
  const secret = "k".repeat(32);

  it("counts together, over a sliding hour", async () => {
    const [one, two] = [a!.limiter("sends"), b!.limiter("sends")];
    expect(await one.hit("v", 2)).toEqual({ allowed: true, retryAfterSeconds: 0 });
    t += 600_000;
    expect((await two.hit("v", 2)).allowed).toBe(true);
    expect(await one.hit("v", 2)).toEqual({ allowed: false, retryAfterSeconds: 3000 });
    expect(await two.hit("v", 2)).toEqual({ allowed: false, retryAfterSeconds: 3000 });
    // Others aren't affected: another visitor, and another kind of thing.
    expect((await two.hit("w", 2)).allowed).toBe(true);
    expect((await a!.limiter("saves").hit("v", 2)).allowed).toBe(true);
    // Being refused doesn't count, so the first one makes room when it's an hour old.
    t += 3_000_001;
    expect((await two.hit("v", 2)).allowed).toBe(true);
    expect((await one.hit("v", 2)).allowed).toBe(false);
    expect((await one.hit("none", 0)).allowed).toBe(false);
  });

  it("never lets more through when many come at once", async () => {
    const all = await Promise.all(Array.from({ length: 30 }, (_, i) => (i % 2 ? a! : b!).limiter("rush").hit("v", 5)));
    expect(all.filter((x) => x.allowed)).toHaveLength(5);
  });

  it("takes a solved challenge once, whichever server it's sent to", async () => {
    const solution = await solveChallenge(spam.createChallenge(secret, { maxNumber: 300, now: t }));
    const taken = await Promise.all([a!, b!, a!].map((s) => spam.verifySolution(secret, solution, s.guard, t)));
    expect(taken.filter(Boolean)).toHaveLength(1);
  });

  it("keeps no addresses, and forgets what has expired", async () => {
    await a!.limiter("sends").hit(spam.visitorKey(secret, "frm_a", "203.0.113.9"), 5);
    const rows = await h.db.select().from(tables.rateLimits);
    expect(rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("203.0.113.9");
    expect(await forgetLimits(h.db, new Date(t))).toBe(0);
    expect(await forgetLimits(h.db, new Date(t + 3 * 3_600_000))).toBe(rows.length);
  });
});
