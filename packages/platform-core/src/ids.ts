/**
 * Platform IDs: a short type prefix plus a ULID, e.g. `rsp_01JF8Z3W9X…`.
 * ULIDs sort by creation time, so listing by ID is listing by age, and they
 * reveal nothing but that time (no counters, no host).
 */

const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"; // Crockford base32
const PREFIX = /^[a-z]{2,8}$/;
const ULID = /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/;

function encodeTime(ms: number): string {
  let out = "";
  for (let i = 0; i < 10; i++) {
    out = ALPHABET[ms % 32] + out;
    ms = Math.floor(ms / 32);
  }
  return out;
}

function encodeRandom(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  let out = "";
  for (const b of bytes) out += ALPHABET[b % 32];
  return out;
}

/** A new ID such as `frm_01JF8Z3W9XKQ…`. `now` is for tests. */
export function newId(prefix: string, now: number = Date.now()): string {
  if (!PREFIX.test(prefix)) throw new Error(`ID prefix "${prefix}" must be 2–8 lowercase letters.`);
  if (!Number.isSafeInteger(now) || now < 0) throw new Error("ID time must be a non-negative whole number of milliseconds.");
  return `${prefix}_${encodeTime(now)}${encodeRandom()}`;
}

/** True if `value` is an ID, optionally with the given prefix. */
export function isId(value: unknown, prefix?: string): value is string {
  if (typeof value !== "string") return false;
  const cut = value.indexOf("_");
  if (cut < 0) return false;
  const p = value.slice(0, cut);
  return PREFIX.test(p) && (prefix === undefined || p === prefix) && ULID.test(value.slice(cut + 1));
}

/** When an ID was made, or null if it isn't one. */
export function idTime(id: string): Date | null {
  if (!isId(id)) return null;
  const ulid = id.slice(id.indexOf("_") + 1);
  let ms = 0;
  for (const ch of ulid.slice(0, 10)) ms = ms * 32 + ALPHABET.indexOf(ch);
  return new Date(ms);
}
