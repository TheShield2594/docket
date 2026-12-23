/**
 * @platform/storage: where uploaded files live. Files stay on the self-hoster's
 * own disk or bucket; nothing is sent to a third party.
 *
 * STAND-IN: `createLocalStorage` writes to a folder and issues HMAC-signed,
 * expiring download URLs served by the platform itself. An S3-compatible
 * implementation can replace it behind the same interface.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import type { Readable } from "node:stream";

export { cleanFileName, isKnownType, sniffType, typeOfExtension } from "./files";

export interface ObjectMeta {
  mimeType: string;
  size: number;
}

export interface Storage {
  putObject(key: string, body: Uint8Array, meta: ObjectMeta): Promise<void>;
  /** A stream of the object, or null if there's none. */
  getObject(key: string): Promise<{ body: Readable; meta: ObjectMeta } | null>;
  /** Deleting a missing object is not an error. */
  deleteObject(key: string): Promise<void>;
  /** A URL that downloads the object until `ttlSeconds` from now. */
  getSignedUrl(key: string, ttlSeconds: number): string;
  /** Checks a signed URL's parts. Returns the key if valid and not expired. */
  verifySignedUrl(key: string, expires: string, signature: string): string | null;
}

/** Keys are lowercase paths like `docket/wsp_x/fil_y`. No `..`, no leading slash. */
const KEY = /^[a-z0-9_-]+(?:\/[a-z0-9_.-]+)*$/i;

export function assertKey(key: string): void {
  if (!KEY.test(key) || key.split("/").some((part) => part === "." || part === "..") || key.length > 512) {
    throw new Error(`"${key}" isn't a valid storage key.`);
  }
}

export interface LocalStorageOptions {
  root: string;
  /** At least 32 characters; signs download URLs. */
  secret: string;
  /** Where the platform serves downloads, e.g. `/api/files`. */
  urlBase: string;
  /** For tests. */
  now?: () => number;
}

export function createLocalStorage(options: LocalStorageOptions): Storage {
  if (options.secret.length < 32) throw new Error("The storage secret must be at least 32 characters.");
  const root = resolve(options.root);
  const now = options.now ?? Date.now;

  const pathOf = (key: string) => {
    assertKey(key);
    const path = resolve(join(root, key));
    /* v8 ignore next -- the key pattern already rules this out; kept as a second lock */
    if (!path.startsWith(root + sep)) throw new Error("Storage key escapes the storage folder.");
    return path;
  };
  const metaPath = (key: string) => `${pathOf(key)}.meta.json`;
  const sign = (key: string, expires: number) => createHmac("sha256", options.secret).update(`${key}\n${expires}`).digest("base64url");

  return {
    async putObject(key, body, meta) {
      const path = pathOf(key);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, body);
      await writeFile(metaPath(key), JSON.stringify(meta));
    },

    async getObject(key) {
      const path = pathOf(key);
      try {
        await stat(path);
      } catch {
        return null;
      }
      const meta = JSON.parse(await readFile(metaPath(key), "utf8")) as ObjectMeta;
      return { body: createReadStream(path), meta };
    },

    async deleteObject(key) {
      await rm(pathOf(key), { force: true });
      await rm(metaPath(key), { force: true });
    },

    getSignedUrl(key, ttlSeconds) {
      assertKey(key);
      const expires = Math.floor(now() / 1000) + ttlSeconds;
      return `${options.urlBase}/${key}?expires=${expires}&signature=${sign(key, expires)}`;
    },

    verifySignedUrl(key, expires, signature) {
      if (!KEY.test(key) || !/^\d{1,12}$/.test(expires)) return null;
      const at = Number(expires);
      if (at < Math.floor(now() / 1000)) return null;
      const given = Buffer.from(signature);
      const expected = Buffer.from(sign(key, at));
      return given.length === expected.length && timingSafeEqual(given, expected) ? key : null;
    },
  };
}
