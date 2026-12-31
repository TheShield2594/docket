import { describe, expect, it } from "vitest";
import {
  checkStamp,
  createChallenge,
  createRateLimiter,
  createReplayGuard,
  honeypotTripped,
  issueStamp,
  screenSubmission,
  verifySolution,
  visitorKey,
} from "../src/server/spam";
import { solveChallenge } from "../src/ui/solve";

const secret = "k".repeat(32);

describe("honeypot", () => {
  it("trips on anything filled in", () => {
    expect(honeypotTripped(undefined)).toBe(false);
    expect(honeypotTripped(null)).toBe(false);
    expect(honeypotTripped("  ")).toBe(false);
    expect(honeypotTripped("http://spam")).toBe(true);
    expect(honeypotTripped(["x"])).toBe(true);
  });
});

describe("visitor keys", () => {
  it("are stable per form and never contain the IP", () => {
    const a = visitorKey(secret, "frm_a", "203.0.113.9");
    expect(a).toBe(visitorKey(secret, "frm_a", "203.0.113.9"));
    expect(a).not.toBe(visitorKey(secret, "frm_b", "203.0.113.9"));
    expect(a).not.toContain("203");
    expect(() => visitorKey("short", "frm_a", "x")).toThrow(/32/);
  });
});

describe("timing stamps", () => {
  const t0 = 1_800_000_000_000;
  const stamp = issueStamp(secret, "frm_a", t0);

  it("accept a human pace", () => {
    expect(checkStamp(secret, "frm_a", stamp, { now: t0 + 60_000 })).toEqual({ ok: true });
  });

  it("reject missing, forged, other-form, too-fast and stale stamps", () => {
    expect(checkStamp(secret, "frm_a", undefined, { now: t0 })).toEqual({ ok: false, reason: "missing" });
    expect(checkStamp(secret, "frm_a", "123.abc", { now: t0 })).toEqual({ ok: false, reason: "forged" });
    expect(checkStamp(secret, "frm_a", "nonsense", { now: t0 })).toEqual({ ok: false, reason: "forged" });
    expect(checkStamp(secret, "frm_b", stamp, { now: t0 + 60_000 })).toEqual({ ok: false, reason: "forged" });
    expect(checkStamp(secret, "frm_a", stamp, { now: t0 + 500 })).toEqual({ ok: false, reason: "too_fast" });
    expect(checkStamp(secret, "frm_a", stamp, { now: t0 + 8 * 24 * 3_600_000 })).toEqual({ ok: false, reason: "expired" });
  });
});

describe("rate limiter", () => {
  it("allows up to the limit per hour, then says when to retry", async () => {
    let t = 0;
    const rl = createRateLimiter({ now: () => t });
    expect((await Promise.all([1, 2, 3].map(() => rl.hit("v", 2)))).map((x) => x.allowed)).toEqual([true, true, false]);
    expect((await rl.hit("other", 2)).allowed).toBe(true);
    t = 1_800_000;
    expect(await rl.hit("v", 2)).toEqual({ allowed: false, retryAfterSeconds: 1800 });
    t = 3_600_001;
    expect((await rl.hit("v", 2)).allowed).toBe(true);
    t = 3 * 3_600_000; // old keys are swept
    expect((await rl.hit("v", 2)).allowed).toBe(true);
  });
});

describe("proof of work", () => {
  it("round-trips: issued by the server, solved by the browser code, verified once", async () => {
    const now = 1_800_000_000_000;
    const ch = createChallenge(secret, { maxNumber: 2_000, now });
    const solution = await solveChallenge(ch);
    expect(solution).not.toBe(null);
    const guard = createReplayGuard(() => now);
    expect(await verifySolution(secret, solution, guard, now)).toBe(true);
    expect(await verifySolution(secret, solution, guard, now)).toBe(false); // replay
  });

  it("rejects tampering, wrong answers, expiry and junk", async () => {
    const now = 1_800_000_000_000;
    const ch = createChallenge(secret, { maxNumber: 500, now, ttlMs: 1000 });
    const good = (await solveChallenge(ch))!;
    const guard = createReplayGuard(() => now);
    expect(await verifySolution(secret, { ...good, number: good.number + 1 }, guard, now)).toBe(false);
    expect(await verifySolution(secret, { ...good, signature: (good.signature[0] === "x" ? "y" : "x") + good.signature.slice(1) }, guard, now)).toBe(false);
    expect(await verifySolution("z".repeat(32), good, guard, now)).toBe(false);
    expect(await verifySolution(secret, good, guard, now + 2000)).toBe(false);
    expect(await verifySolution(secret, { ...good, salt: "nodot" }, guard, now)).toBe(false);
    for (const junk of [null, "x", {}, { ...good, number: "1" }]) expect(await verifySolution(secret, junk, guard, now)).toBe(false);
  });

  it("can be cancelled, and gives up past maxNumber", async () => {
    const ch = createChallenge(secret, { maxNumber: 50_000 });
    const ctrl = new AbortController();
    ctrl.abort();
    expect(await solveChallenge(ch, { signal: ctrl.signal })).toBe(null);
    expect(await solveChallenge({ ...ch, challenge: "0".repeat(64), maxNumber: 600 })).toBe(null);
  });

  it("guards forget expired challenges", async () => {
    let t = 0;
    const guard = createReplayGuard(() => t);
    expect(await guard.claim("a", 10)).toBe(true);
    t = 11;
    expect(await guard.claim("a", 20)).toBe(true);
  });
});

describe("screenSubmission", () => {
  const now = 1_800_000_000_000;
  const base = (over: Partial<Parameters<typeof screenSubmission>[0]> = {}) =>
    screenSubmission({
      secret,
      formId: "frm_a",
      settings: { honeypot: true, rateLimitPerHour: 2, captcha: "none" },
      ip: "198.51.100.4",
      stamp: issueStamp(secret, "frm_a", now - 60_000),
      honeypot: "",
      proof: null,
      limiter: createRateLimiter({ now: () => now }),
      guard: createReplayGuard(() => now),
      now,
      ...over,
    });

  it("lets people through", async () => {
    expect(await base()).toEqual({ ok: true });
  });

  it("quietly drops bots: honeypot and instant submissions", async () => {
    expect(await base({ honeypot: "buy now" })).toEqual({ ok: false, spam: true, reason: "honeypot" });
    expect(await base({ honeypot: "buy now", settings: { honeypot: false, rateLimitPerHour: 2, captcha: "none" } })).toEqual({ ok: true });
    expect(await base({ stamp: issueStamp(secret, "frm_a", now - 100) })).toEqual({ ok: false, spam: true, reason: "too_fast" });
  });

  it("tells people what to do when it might be them", async () => {
    expect(await base({ stamp: "x.y" })).toMatchObject({ ok: false, spam: false, message: expect.stringContaining("Reload") });
    const limiter = createRateLimiter({ now: () => now });
    await base({ limiter });
    await base({ limiter });
    expect(await base({ limiter })).toMatchObject({ ok: false, spam: false, retryAfterSeconds: 3600, message: expect.stringContaining("60 minutes") });
  });

  it("checks the proof of work when the form asks for it", async () => {
    const settings = { honeypot: true, rateLimitPerHour: 5, captcha: "altcha" as const };
    expect(await base({ settings })).toMatchObject({ ok: false, spam: false });
    const proof = await solveChallenge(createChallenge(secret, { maxNumber: 300, now }));
    expect(await base({ settings, proof })).toEqual({ ok: true });
  });
});
