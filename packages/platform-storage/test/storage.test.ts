import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text } from "node:stream/consumers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { assertKey, createLocalStorage, type Storage } from "../src";

let root: string;
let storage: Storage;
let clock = 1_700_000_000_000;

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "storage-"));
  storage = createLocalStorage({ root, secret: "s".repeat(32), urlBase: "/api/files", now: () => clock });
});
afterAll(() => rm(root, { recursive: true, force: true }));

describe("local storage stand-in", () => {
  it("stores, reads and deletes objects", async () => {
    await storage.putObject("docket/wsp_a/fil_1", new TextEncoder().encode("hello"), { mimeType: "text/plain", size: 5 });
    const got = await storage.getObject("docket/wsp_a/fil_1");
    expect(got?.meta).toEqual({ mimeType: "text/plain", size: 5 });
    expect(await text(got!.body)).toBe("hello");
    await storage.deleteObject("docket/wsp_a/fil_1");
    expect(await storage.getObject("docket/wsp_a/fil_1")).toBe(null);
    await expect(storage.deleteObject("docket/wsp_a/fil_1")).resolves.toBeUndefined();
  });

  it("refuses keys that could leave the folder", () => {
    for (const bad of ["../x", "/abs", "a/../../b", "a//b", "a/./b", "a\\b", "", "x".repeat(513)]) {
      expect(() => assertKey(bad)).toThrow(/valid storage key/);
    }
    expect(() => assertKey("docket/wsp_a/fil_1.pdf")).not.toThrow();
  });

  it("signs download URLs that expire", () => {
    const url = new URL(storage.getSignedUrl("docket/wsp_a/fil_1", 60), "http://x");
    const expires = url.searchParams.get("expires")!;
    const signature = url.searchParams.get("signature")!;
    expect(url.pathname).toBe("/api/files/docket/wsp_a/fil_1");
    expect(storage.verifySignedUrl("docket/wsp_a/fil_1", expires, signature)).toBe("docket/wsp_a/fil_1");
    expect(storage.verifySignedUrl("docket/wsp_a/fil_2", expires, signature)).toBe(null);
    expect(storage.verifySignedUrl("docket/wsp_a/fil_1", String(Number(expires) + 1), signature)).toBe(null);
    expect(storage.verifySignedUrl("docket/wsp_a/fil_1", expires, "short")).toBe(null);
    expect(storage.verifySignedUrl("../x", expires, signature)).toBe(null);
    expect(storage.verifySignedUrl("docket/wsp_a/fil_1", "soon", signature)).toBe(null);
    clock += 61_000;
    expect(storage.verifySignedUrl("docket/wsp_a/fil_1", expires, signature)).toBe(null);
  });

  it("needs a long secret", () => {
    expect(() => createLocalStorage({ root, secret: "short", urlBase: "/f" })).toThrow(/32/);
  });
});
