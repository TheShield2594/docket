/**
 * @platform/storage: where uploaded files live. Files stay on the self-hoster's
 * own disk or bucket; nothing is sent to a third party. Either way the platform
 * serves them itself, with signed, expiring URLs.
 */
import { buffer } from "node:stream/consumers";
import type { Readable } from "node:stream";
import { createLocalStorage, localKeys } from "./local";
import { createS3Storage } from "./s3";

export { cleanFileName, isKnownType, sniffType, typeOfExtension } from "./files";
export { createLocalStorage, localKeys, type LocalStorageOptions } from "./local";
export { createS3Storage, StorageError, type S3Options } from "./s3";
export { assertKey } from "./sign";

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

type Env = Record<string, string | undefined>;
const folderOf = (env: Env) => env.STORAGE_DIR || "./.data/files";

/** A bucket if `S3_BUCKET` is set, or else the folder `STORAGE_DIR`. */
export function storageFromEnv(env: Env): Storage {
  const need = (name: string) => {
    const value = env[name];
    if (!value) throw new Error(`${name} must be set${name.startsWith("S3_") ? " to keep files in a bucket" : ""}.`);
    return value;
  };
  const shared = { secret: need("STORAGE_SECRET"), urlBase: "/api/files" };
  if (!env.S3_BUCKET) return createLocalStorage({ root: folderOf(env), ...shared });
  const encryption = env.S3_ENCRYPTION || undefined;
  if (encryption !== undefined && encryption !== "AES256" && encryption !== "aws:kms") throw new Error("S3_ENCRYPTION must be AES256 or aws:kms.");
  return createS3Storage({ endpoint: need("S3_ENDPOINT"), bucket: env.S3_BUCKET, region: env.S3_REGION || "us-east-1", accessKeyId: need("S3_ACCESS_KEY_ID"), secretAccessKey: need("S3_SECRET_ACCESS_KEY"), encryption, ...shared });
}

/**
 * Copies every file in the storage folder to `to`, a few at a time, and reads each back to
 * check it. Nothing is deleted here, and what's been copied already is left out, so it can be
 * stopped and run again.
 */
export async function copyFolder(env: Env, to: Storage, note: (done: number, of: number) => void = () => {}): Promise<{ copied: number; there: number }> {
  const from = createLocalStorage({ root: folderOf(env), secret: "-".repeat(32), urlBase: "" });
  const keys = await localKeys(folderOf(env));
  const out = { copied: 0, there: 0 };
  let next = 0;
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let key = keys[next++]; key !== undefined; key = keys[next++]) {
        const file = await from.getObject(key);
        // Deleted since the list was made.
        if (!file) continue;
        const bytes = await buffer(file.body);
        const same = async () => {
          const got = await to.getObject(key!);
          return got !== null && bytes.equals(await buffer(got.body));
        };
        if (await same()) out.there++;
        else {
          await to.putObject(key, bytes, file.meta);
          if (!(await same())) throw new Error(`"${key}" didn't arrive as it was sent.`);
          out.copied++;
        }
        note(out.copied + out.there, keys.length);
      }
    }),
  );
  return out;
}
