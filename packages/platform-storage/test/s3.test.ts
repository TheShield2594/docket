/**
 * Against a real S3 server. TEST_S3_ENDPOINT names one, with TEST_S3_ACCESS_KEY_ID and
 * TEST_S3_SECRET_ACCESS_KEY; it makes a bucket of its own there.
 */
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { AwsClient } from "aws4fetch";
import { beforeAll, describe, expect, it } from "vitest";
import { copyFolder, createLocalStorage, createS3Storage, localKeys, storageFromEnv, type Storage } from "../src";

const { TEST_S3_ENDPOINT: endpoint, TEST_S3_ACCESS_KEY_ID: accessKeyId = "", TEST_S3_SECRET_ACCESS_KEY: secretAccessKey = "" } = process.env;
if (!endpoint && process.env.CI) throw new Error("TEST_S3_ENDPOINT must be set in CI.");
const secret = "s".repeat(32);
const bytes = (s: string) => new TextEncoder().encode(s);

describe.skipIf(!endpoint)("files in a bucket", () => {
  const bucket = `docket-test-${Date.now()}`;
  const options = { endpoint: endpoint!, bucket, region: "us-east-1", accessKeyId, secretAccessKey, secret, urlBase: "/api/files" };
  const admin = new AwsClient({ accessKeyId, secretAccessKey, region: "us-east-1", service: "s3" });
  let storage: Storage;
  beforeAll(async () => {
    expect((await admin.fetch(`${endpoint}/${bucket}`, { method: "PUT" })).status).toBe(200);
    storage = createS3Storage(options);
  });

  it("stores, reads and deletes objects", async () => {
    const key = "docket/wsp_a/fil_1";
    const big = new Uint8Array(6_000_000).map((_, i) => i % 251);
    await storage.putObject(key, big, { mimeType: "image/png", size: big.length });
    const got = await storage.getObject(key);
    expect(got?.meta).toEqual({ mimeType: "image/png", size: big.length });
    expect((await buffer(got!.body)).equals(big)).toBe(true);
    // Not open to anyone who guesses the address.
    expect((await fetch(`${endpoint}/${bucket}/${key}`)).status).toBe(403);
    await storage.deleteObject(key);
    expect(await storage.getObject(key)).toBeNull();
    await expect(storage.deleteObject(key)).resolves.toBeUndefined();
  });

  it("says so when it can't, rather than that a file has gone", async () => {
    const wrong = createS3Storage({ ...options, secretAccessKey: "wrong-secret" });
    await expect(wrong.getObject("a/b")).rejects.toThrow(/403/);
    await expect(wrong.putObject("a/b", bytes("x"), { mimeType: "text/plain", size: 1 })).rejects.toThrow(/refused a file: 403/);
    await expect(wrong.deleteObject("a/b")).rejects.toThrow(/403/);
    await expect(createS3Storage({ ...options, bucket: "no-such-bucket" }).getObject("a/b")).rejects.toThrow(/NoSuchBucket/);
  });

  it("takes over a folder, and can be run again", async () => {
    const root = await mkdtemp(join(tmpdir(), "storage-"));
    const local = createLocalStorage({ root, secret, urlBase: "/x" });
    for (const n of [1, 2, 3]) await local.putObject(`team/wsp_a/obj_${n}`, bytes(`file ${n}`), { mimeType: "text/plain", size: 6 });
    expect(await localKeys(root)).toHaveLength(3);
    const seen: number[] = [];
    expect(await copyFolder({ STORAGE_DIR: root }, storage, (n) => seen.push(n))).toEqual({ copied: 3, there: 0 });
    expect(seen).toEqual([1, 2, 3]);
    await storage.putObject("team/wsp_a/obj_2", bytes("halfwa"), { mimeType: "text/plain", size: 6 });
    expect(await copyFolder({ STORAGE_DIR: root }, storage)).toEqual({ copied: 1, there: 2 });
    expect(await text((await storage.getObject("team/wsp_a/obj_2"))!.body)).toBe("file 2");
    expect(await localKeys(root)).toHaveLength(3);
    await rm(root, { recursive: true });
  });
});

describe("a bucket's settings", () => {
  const S3 = { STORAGE_SECRET: secret, S3_BUCKET: "docket", S3_ENDPOINT: "http://localhost:9", S3_ACCESS_KEY_ID: "a", S3_SECRET_ACCESS_KEY: "b" };

  it("come from the environment, and a folder is used without them", () => {
    expect(() => storageFromEnv({})).toThrow(/STORAGE_SECRET/);
    expect(storageFromEnv({ STORAGE_SECRET: secret }).getSignedUrl("a/b", 60)).toMatch(/^\/api\/files\/a\/b\?/);
    expect(storageFromEnv(S3).getSignedUrl("a/b", 60)).toMatch(/^\/api\/files\/a\/b\?/);
    expect(() => storageFromEnv({ ...S3, S3_ENDPOINT: "" })).toThrow("S3_ENDPOINT must be set to keep files in a bucket.");
    expect(() => storageFromEnv({ ...S3, S3_ENCRYPTION: "yes" })).toThrow(/AES256/);
    expect(() => storageFromEnv({ ...S3, S3_BUCKET: "Not A Bucket" })).toThrow(/bucket's name/);
    expect(() => storageFromEnv({ ...S3, S3_ENDPOINT: "ftp://x" })).toThrow(/http/);
  });

  it("ask for encryption, and refuse keys that aren't ours", async () => {
    const asked: (string | string[] | undefined)[] = [];
    const server = createServer((req, res) => {
      asked.push(req.headers["x-amz-server-side-encryption"]);
      req.resume().on("end", () => res.end());
    }).listen(0, "127.0.0.1");
    await new Promise((r) => server.once("listening", r));
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await storageFromEnv({ ...S3, S3_ENDPOINT: at, S3_ENCRYPTION: "AES256" }).putObject("a/b", bytes("x"), { mimeType: "text/plain", size: 1 });
    await storageFromEnv({ ...S3, S3_ENDPOINT: at }).putObject("a/b", bytes("x"), { mimeType: "text/plain", size: 1 });
    expect(asked).toEqual(["AES256", undefined]);
    await expect(storageFromEnv({ ...S3, S3_ENDPOINT: at }).getObject("../x")).rejects.toThrow(/valid storage key/);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    await expect(storageFromEnv({ ...S3, S3_ENDPOINT: at }).getObject("a/b")).rejects.toThrow(/can't be reached/);
  });
});
