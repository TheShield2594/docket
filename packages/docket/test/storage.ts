/** Where tests keep files: a bucket of their own on the server TEST_S3_ENDPOINT names, as in CI, or a folder. */
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLocalStorage, createS3Storage, type Storage } from "@platform/storage";
import { AwsClient } from "aws4fetch";

export async function testStorage(): Promise<{ storage: Storage; drop: () => Promise<void> }> {
  const shared = { secret: "t".repeat(32), urlBase: "/files" };
  const { TEST_S3_ENDPOINT: endpoint, TEST_S3_ACCESS_KEY_ID: accessKeyId = "", TEST_S3_SECRET_ACCESS_KEY: secretAccessKey = "" } = process.env;
  if (endpoint) {
    const bucket = `docket-${randomBytes(6).toString("hex")}`;
    const made = await new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "us-east-1" }).fetch(`${endpoint}/${bucket}`, { method: "PUT" });
    if (!made.ok) throw new Error(`Couldn't make a bucket: ${made.status}`);
    return { storage: createS3Storage({ endpoint, bucket, region: "us-east-1", accessKeyId, secretAccessKey, ...shared }), drop: async () => {} };
  }
  const root = await mkdtemp(join(tmpdir(), "docket-files-"));
  return { storage: createLocalStorage({ root, ...shared }), drop: () => rm(root, { recursive: true, force: true }) };
}
