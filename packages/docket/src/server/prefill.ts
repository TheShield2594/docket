/**
 * Signed links: `/f/<slug>?p=<answers>.<signature>`, where the answers are JSON by
 * field ID in base64url, and the signature is the HMAC-SHA256 of that text with the
 * form's own key, in base64url too. Simple enough for any other system to make.
 * They're signed, not secret: whoever has the link can read what's in it.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { Database } from "@platform/db";
import { eq } from "drizzle-orm";
import { SIGNED_SHAPE } from "../engine/prefill";
import { prefillKeys } from "./db/schema";

/** Longer than this, and it isn't read. Browsers and servers give up on links not much longer. */
export const MAX_SIGNED = 8000;

export const newKey = () => randomBytes(32).toString("base64url");

const signature = (key: string, payload: string) => createHmac("sha256", key).update(payload).digest();

/** The `p` parameter for these answers. */
export function signAnswers(key: string, answers: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(answers), "utf8").toString("base64url");
  return `${payload}.${signature(key, payload).toString("base64url")}`;
}

/** The answers in a `p` parameter, or null if this key didn't sign them. */
export function readSigned(key: string, token: unknown): Record<string, unknown> | null {
  if (typeof token !== "string" || token.length > MAX_SIGNED) return null;
  const parts = SIGNED_SHAPE.exec(token);
  if (!parts) return null;
  const given = Buffer.from(parts[2]!, "base64url");
  const right = signature(key, parts[1]!);
  if (given.length !== right.length || !timingSafeEqual(given, right)) return null;
  try {
    const answers: unknown = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8"));
    return typeof answers === "object" && answers !== null && !Array.isArray(answers) ? (answers as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The answers a form's link carries, if its signature is right. */
export async function signedAnswers(db: Pick<Database, "select">, formId: string, token: unknown): Promise<Record<string, unknown> | null> {
  if (typeof token !== "string" || !token) return null;
  const [row] = await db.select({ key: prefillKeys.key }).from(prefillKeys).where(eq(prefillKeys.formId, formId));
  return row ? readSigned(row.key, token) : null;
}
