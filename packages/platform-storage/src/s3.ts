/** Files in a bucket on any server that speaks S3: MinIO, Garage, Ceph, or a cloud's. */
import { Readable } from "node:stream";
import type { ReadableStream } from "node:stream/web";
import { AwsV4Signer } from "aws4fetch";
import type { Storage } from "./index";
import { assertKey, createSigner, type SignerOptions } from "./sign";

export interface S3Options extends SignerOptions {
  /** The server's address, without the bucket, e.g. `http://localhost:9000`. */
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  /** Asks the server to encrypt what it stores. It has to be set up for it. */
  encryption?: "AES256" | "aws:kms" | undefined;
}

export class StorageError extends Error {
  override name = "StorageError";
}

/** For connecting and for the answer to begin; a big file may take longer to arrive. */
const TIMEOUT_MS = 30_000;

export function createS3Storage(options: S3Options): Storage {
  const { protocol, pathname, search } = new URL(options.endpoint);
  if (!/^https?:$/.test(protocol) || search) throw new Error("The S3 endpoint must be an http:// or https:// address.");
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(options.bucket)) throw new Error(`"${options.bucket}" isn't a bucket's name.`);
  const base = `${new URL(options.endpoint).origin}${pathname.replace(/\/+$/, "")}/${options.bucket}`;

  async function ask(method: string, key: string, init: { body?: Uint8Array<ArrayBuffer>; headers?: Record<string, string> } = {}): Promise<Response> {
    assertKey(key);
    const stop = new AbortController();
    // A file on its way out counts too, so it's given time for its size.
    const timer = setTimeout(() => stop.abort(), TIMEOUT_MS + (init.body?.byteLength ?? 0) / 100);
    const { accessKeyId, secretAccessKey, region } = options;
    try {
      for (let tries = 1; ; tries++) {
        const signed = await new AwsV4Signer({ url: `${base}/${key}`, method, ...init, accessKeyId, secretAccessKey, region, service: "s3" }).sign();
        // The bytes themselves, not a Request with them: Next.js sends those without their length, which S3 needs.
        const res = await fetch(signed.url, { method, headers: signed.headers, ...(init.body ? { body: init.body } : {}), signal: stop.signal, cache: "no-store" });
        // Asking for any of these twice does no harm.
        if (tries === 3 || (res.status < 500 && res.status !== 429)) return res;
        await res.body?.cancel();
        await new Promise((r) => setTimeout(r, 200 * tries));
      }
    } catch (e) {
      throw new StorageError("The file storage can't be reached.", { cause: e });
    } finally {
      clearTimeout(timer);
    }
  }
  /** What the server said went wrong, for the log. Never shown to people. */
  async function failed(res: Response, doing: string): Promise<StorageError> {
    const said = /<Code>(\w+)<\/Code>/.exec(await res.text().catch(() => ""))?.[1];
    return new StorageError(`The file storage refused ${doing}: ${res.status}${said ? ` ${said}` : ""}.`);
  }

  return {
    async putObject(key, body, meta) {
      const res = await ask("PUT", key, {
        body: new Uint8Array(body),
        headers: { "Content-Type": meta.mimeType, ...(options.encryption ? { "x-amz-server-side-encryption": options.encryption } : {}) },
      });
      if (!res.ok) throw await failed(res, "a file");
      await res.body?.cancel();
    },

    async getObject(key) {
      const res = await ask("GET", key);
      if (res.status === 404) {
        const error = await failed(res, "to read");
        // Without its bucket nothing works, which mustn't pass for one file having gone.
        if (error.message.includes("NoSuchBucket")) throw error;
        return null;
      }
      if (!res.ok || !res.body) throw await failed(res, "to read a file");
      return { body: Readable.fromWeb(res.body as ReadableStream), meta: { mimeType: res.headers.get("content-type") ?? "application/octet-stream", size: Number(res.headers.get("content-length") ?? 0) } };
    },

    async deleteObject(key) {
      const res = await ask("DELETE", key);
      if (!res.ok && res.status !== 404) throw await failed(res, "to delete a file");
      await res.body?.cancel();
    },

    ...createSigner(options),
  };
}
