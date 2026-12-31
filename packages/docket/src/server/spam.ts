/**
 * Spam protection that needs no third party and keeps nothing about people.
 *
 * - **Honeypot**: a field people never see. Bots fill it in.
 * - **Timing**: a signed "form shown at" stamp. A submission seconds after the
 *   page loaded, or with a forged or very old stamp, isn't from a person.
 * - **Rate limit**: per form and per visitor, where the visitor is an HMAC of
 *   their IP address. The IP itself is never stored or logged.
 * - **Proof of work** (the form's `captcha: "altcha"` setting): the browser
 *   finds a number whose hash matches a server-signed challenge. It takes a
 *   person's device about a second in the background and needs no puzzle,
 *   cookie or outside service. Expensive at bot scale.
 */
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const HONEYPOT_NAME = "dk_contact_extra";

/** True if the honeypot field has anything in it. */
export function honeypotTripped(value: unknown): boolean {
  return typeof value === "string" ? value.trim() !== "" : value !== undefined && value !== null;
}

const hmac = (secret: string, text: string) => createHmac("sha256", secret).update(text).digest("base64url");

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

function assertSecret(secret: string): void {
  if (secret.length < 32) throw new Error("The spam-protection secret must be at least 32 characters.");
}

/** A stable, unreadable key for a visitor on one form. The same IP gives a different key on another form. */
export function visitorKey(secret: string, formId: string, ip: string): string {
  assertSecret(secret);
  return hmac(secret, `visitor\n${formId}\n${ip}`).slice(0, 22);
}

// ---------------------------------------------------------------- timing

export interface StampCheck {
  ok: boolean;
  reason?: "missing" | "forged" | "too_fast" | "expired";
}

/** A signed "form shown at" stamp for a form, to send back with the submission. */
export function issueStamp(secret: string, formId: string, now: number = Date.now()): string {
  assertSecret(secret);
  return `${now}.${hmac(secret, `stamp\n${formId}\n${now}`)}`;
}

/**
 * Checks a stamp. People take longer than `minMs` to fill in any form; save-and-resume
 * covers anyone slower than `maxMs`, since resuming issues a new stamp.
 */
export function checkStamp(
  secret: string,
  formId: string,
  stamp: unknown,
  { now = Date.now(), minMs = 2_000, maxMs = 7 * 24 * 3_600_000 }: { now?: number; minMs?: number; maxMs?: number } = {},
): StampCheck {
  if (typeof stamp !== "string" || !stamp) return { ok: false, reason: "missing" };
  const [at, sig] = stamp.split(".", 2);
  if (!at || !sig || !/^\d{1,15}$/.test(at) || !safeEqual(sig, hmac(secret, `stamp\n${formId}\n${at}`))) return { ok: false, reason: "forged" };
  const age = now - Number(at);
  if (age < minMs) return { ok: false, reason: "too_fast" };
  if (age > maxMs) return { ok: false, reason: "expired" };
  return { ok: true };
}

// ---------------------------------------------------------------- rate limit

export interface RateLimiter {
  /** Counts one attempt for `key` and says whether it's allowed. One that isn't doesn't count. */
  hit(key: string, limit: number): Promise<RateLimit>;
}
export interface RateLimit {
  allowed: boolean;
  retryAfterSeconds: number;
}

/**
 * Sliding one-hour window, kept in this process's memory: gone when it restarts, and not
 * shared. `createSharedLimits` in ./limits keeps the same in the database, for every server.
 */
export function createRateLimiter({ windowMs = 3_600_000, now = Date.now }: { windowMs?: number; now?: () => number } = {}): RateLimiter {
  const hits = new Map<string, number[]>();
  let lastSweep = now();
  return {
    async hit(key, limit) {
      const t = now();
      if (t - lastSweep > windowMs) {
        for (const [k, times] of hits) if (times.every((x) => t - x >= windowMs)) hits.delete(k);
        lastSweep = t;
      }
      const recent = (hits.get(key) ?? []).filter((x) => t - x < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        return { allowed: false, retryAfterSeconds: Math.ceil((recent[0]! + windowMs - t) / 1000) };
      }
      recent.push(t);
      hits.set(key, recent);
      return { allowed: true, retryAfterSeconds: 0 };
    },
  };
}

// ---------------------------------------------------------------- proof of work

export interface Challenge {
  algorithm: "SHA-256";
  /** Hex SHA-256 of `salt + number` for some number in [0, maxNumber]. */
  challenge: string;
  /** `<random>.<expires ms>`. */
  salt: string;
  maxNumber: number;
  signature: string;
}

export interface Solution {
  challenge: string;
  salt: string;
  signature: string;
  number: number;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

/** A new challenge. About `maxNumber / 2` hashes to solve on average. */
export function createChallenge(secret: string, { maxNumber = 50_000, ttlMs = 30 * 60_000, now = Date.now() } = {}): Challenge {
  assertSecret(secret);
  const salt = `${randomBytes(12).toString("hex")}.${now + ttlMs}`;
  const number = randomBytes(4).readUInt32BE() % (maxNumber + 1);
  const challenge = sha256(`${salt}${number}`);
  return { algorithm: "SHA-256", challenge, salt, maxNumber, signature: hmac(secret, `pow\n${challenge}`) };
}

/** Remembers solved challenges until they expire, so each can be used once. */
export interface ReplayGuard {
  /** False if the challenge was already used. */
  claim(challenge: string, expiresAt: number): Promise<boolean>;
}
/** In this process's memory. */
export function createReplayGuard(now: () => number = Date.now): ReplayGuard {
  const used = new Map<string, number>();
  return {
    async claim(challenge, expiresAt) {
      const t = now();
      for (const [c, exp] of used) if (exp < t) used.delete(c);
      if (used.has(challenge)) return false;
      used.set(challenge, expiresAt);
      return true;
    },
  };
}

/** Checks a solved challenge: signed by us, not expired, correct, and not used before. */
export async function verifySolution(secret: string, solution: unknown, guard: ReplayGuard, now: number = Date.now()): Promise<boolean> {
  if (!solution || typeof solution !== "object") return false;
  const s = solution as Partial<Solution>;
  if (typeof s.challenge !== "string" || typeof s.salt !== "string" || typeof s.signature !== "string" || !Number.isSafeInteger(s.number)) return false;
  if (!safeEqual(s.signature, hmac(secret, `pow\n${s.challenge}`))) return false;
  const expires = Number(s.salt.split(".")[1]);
  if (!Number.isFinite(expires) || expires < now) return false;
  if (sha256(`${s.salt}${s.number}`) !== s.challenge) return false;
  return guard.claim(s.challenge, expires);
}

// ---------------------------------------------------------------- all together

export type ScreenResult =
  | { ok: true }
  /** Looks automated. Answer as if it worked, and save nothing. */
  | { ok: false; spam: true; reason: string }
  /** Could be a person: say what to do. */
  | { ok: false; spam: false; message: string; retryAfterSeconds?: number };

export interface ScreenInput {
  secret: string;
  formId: string;
  settings: { honeypot: boolean; rateLimitPerHour: number; captcha: "none" | "altcha" };
  /** IP address; turned into an unreadable key and not kept. */
  ip: string;
  stamp: unknown;
  honeypot: unknown;
  proof: unknown;
  limiter: RateLimiter;
  guard: ReplayGuard;
  now?: number;
}

/** Runs a form's spam checks on one submission, cheapest first. */
export async function screenSubmission(input: ScreenInput): Promise<ScreenResult> {
  const now = input.now ?? Date.now();
  if (input.settings.honeypot && honeypotTripped(input.honeypot)) return { ok: false, spam: true, reason: "honeypot" };

  const stamp = checkStamp(input.secret, input.formId, input.stamp, { now });
  if (!stamp.ok) {
    if (stamp.reason === "too_fast") return { ok: false, spam: true, reason: "too_fast" };
    return { ok: false, spam: false, message: "This page has been open too long or didn't load properly. Reload it and submit again." };
  }

  const limit = await input.limiter.hit(visitorKey(input.secret, input.formId, input.ip), input.settings.rateLimitPerHour);
  if (!limit.allowed) {
    const minutes = Math.max(1, Math.ceil(limit.retryAfterSeconds / 60));
    return {
      ok: false,
      spam: false,
      message: `This form has had a lot of responses from your connection. Try again in ${minutes} ${minutes === 1 ? "minute" : "minutes"}.`,
      retryAfterSeconds: limit.retryAfterSeconds,
    };
  }

  if (input.settings.captcha === "altcha" && !(await verifySolution(input.secret, input.proof, input.guard, now))) {
    return { ok: false, spam: false, message: "We couldn't check this came from a browser. Reload the page and submit again." };
  }
  return { ok: true };
}
