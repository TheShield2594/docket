/** The second step of signing in: codes from an authenticator app (RFC 6238), and recovery codes for when it's lost. */
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, randomInt } from "node:crypto";

const STEP = 30_000;
const BASE32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/** Without letters and digits that look alike. */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";

/** Groups of five, joined with dashes. Four groups is about 100 bits. */
export const readable = (groups: number): string => Array.from({ length: groups }, () => Array.from({ length: 5 }, () => LETTERS[randomInt(LETTERS.length)]).join("")).join("-");
export const newPassword = (): string => readable(4);

export function base32(bytes: Uint8Array): string {
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  return (bits.match(/.{1,5}/g) ?? []).map((five) => BASE32[parseInt(five.padEnd(5, "0"), 2)]).join("");
}

export function codeAt(secret: Uint8Array, step: number): string {
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(step));
  const mac = createHmac("sha1", secret).update(counter).digest();
  const at = mac[19]! & 15;
  return String((mac.readUInt32BE(at) & 0x7fffffff) % 1_000_000).padStart(6, "0");
}
/** Which half minute a code is for, or null. Allows for a clock half a minute out, but not for a step already used. */
export function stepOf(secret: Uint8Array, code: string, now: number, after: number): number | null {
  const step = Math.floor(now / STEP);
  return [step, step - 1, step + 1].find((s) => s > after && codeAt(secret, s) === code) ?? null;
}

/** Ten codes that each work once, and what's kept of them. They're too long to guess, so a plain hash does. */
export function newRecovery(id: string): { codes: string[]; kept: string[] } {
  const codes = Array.from({ length: 10 }, () => readable(3));
  return { codes, kept: codes.map((c) => recoveryHash(id, c)) };
}
export const recoveryHash = (id: string, code: string): string => createHash("sha256").update(`${id}\n${code.toLowerCase().replace(/[^a-z0-9]/g, "")}`).digest("base64url");

/** Encrypts an app's secret for the file, so the file alone isn't enough to make codes. Tied to the person. */
const keyFrom = (secret: string) => Buffer.from(hkdfSync("sha256", secret, "", "platform sign-in codes", 32));
export function seal(key: string, id: string, plain: Uint8Array): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keyFrom(key), iv).setAAD(Buffer.from(id));
  return Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]).toString("base64url");
}
/** Null if it was changed, or sealed for someone else or with another key. */
export function unseal(key: string, id: string, sealed: string): Buffer | null {
  const all = Buffer.from(sealed, "base64url");
  if (all.length < 29) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", keyFrom(key), all.subarray(0, 12)).setAAD(Buffer.from(id));
    d.setAuthTag(all.subarray(-16));
    return Buffer.concat([d.update(all.subarray(12, -16)), d.final()]);
  } catch {
    return null;
  }
}
