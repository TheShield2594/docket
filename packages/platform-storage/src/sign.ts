import { createHmac, timingSafeEqual } from "node:crypto";

/** Keys are lowercase paths like `docket/wsp_x/fil_y`. No `..`, no leading slash. */
const KEY = /^[a-z0-9_-]+(?:\/[a-z0-9_.-]+)*$/i;

export function assertKey(key: string): void {
  if (!KEY.test(key) || key.split("/").some((part) => part === "." || part === "..") || key.length > 512) {
    throw new Error(`"${key}" isn't a valid storage key.`);
  }
}

export interface SignerOptions {
  /** At least 32 characters; signs download URLs. */
  secret: string;
  /** Where the platform serves downloads, e.g. `/api/files`. */
  urlBase: string;
  /** For tests. */
  now?: (() => number) | undefined;
}

/** Download URLs that the platform serves itself, wherever the files are kept, so a bucket never has to be public. */
export function createSigner({ secret, urlBase, now = Date.now }: SignerOptions) {
  if (secret.length < 32) throw new Error("The storage secret must be at least 32 characters.");
  const sign = (key: string, expires: number) => createHmac("sha256", secret).update(`${key}\n${expires}`).digest("base64url");
  return {
    getSignedUrl(key: string, ttlSeconds: number): string {
      assertKey(key);
      const expires = Math.floor(now() / 1000) + ttlSeconds;
      return `${urlBase}/${key}?expires=${expires}&signature=${sign(key, expires)}`;
    },
    verifySignedUrl(key: string, expires: string, signature: string): string | null {
      if (!KEY.test(key) || !/^\d{1,12}$/.test(expires)) return null;
      const at = Number(expires);
      if (at < Math.floor(now() / 1000)) return null;
      const given = Buffer.from(signature);
      const expected = Buffer.from(sign(key, at));
      return given.length === expected.length && timingSafeEqual(given, expected) ? key : null;
    },
  };
}
