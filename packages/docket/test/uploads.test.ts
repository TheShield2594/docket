import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import type { Storage } from "@platform/storage";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanFileName, createFormService, createUploadService, recountStorage, sniffType, tables, type Outbox, UploadError, type UploadErrorCode } from "../src/server";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";
import { testStorage } from "./storage";

const h = (await testDb()) as TestDb;

const PDF = new TextEncoder().encode("%PDF-1.7\n...");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0]);

describe("file helpers", () => {
  it("recognise common types by content", () => {
    expect(sniffType(PDF)).toBe("application/pdf");
    expect(sniffType(PNG)).toBe("image/png");
    expect(sniffType(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    expect(sniffType(new TextEncoder().encode("GIF89a.."))).toBe("image/gif");
    expect(sniffType(new TextEncoder().encode("RIFF....WEBPVP8 "))).toBe("image/webp");
    expect(sniffType(new TextEncoder().encode("hello"))).toBe(null);
  });

  it("clean file names", () => {
    expect(cleanFileName("C:\\Users\\ada\\pay slip.pdf")).toBe("pay slip.pdf");
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("...hidden")).toBe("hidden");
    expect(cleanFileName("a\u0000b<c>.pdf")).toBe("abc.pdf");
    expect(cleanFileName("///")).toBe("file");
    const long = cleanFileName(`${"x".repeat(300)}.pdf`);
    expect(long).toHaveLength(200);
    expect(long.endsWith(".pdf")).toBe(true);
    expect(cleanFileName("y".repeat(300))).toHaveLength(200);
  });
});

describe.skipIf(!h)("uploads", () => {
  let storage: Storage;
  let drop: () => Promise<void>;
  const billing = createMemoryBilling();
  const counted = async () => (await billing.recordUsage("wsp_dev", "docket", "storage_bytes", 0)).used;
  let svc: ReturnType<typeof createUploadService>;
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const editor = auth.sessionFromCookie(auth.signIn("usr_dev_james"))!;

  beforeAll(async () => {
    ({ storage, drop } = await testStorage());
    svc = createUploadService({ db: h.db, storage, billing });
    const forms = createFormService({ db: h.db, auth });
    const f = await forms.create(editor, { title: "Proof", slug: "proof-form" });
    await forms.saveDraft(
      editor,
      f.id,
      formInput([
        { id: "proof", type: "file", label: "Proof", accept: ["application/pdf", "image/*"], maxSizeMb: 0.001 },
        { id: "anything", type: "file", label: "Anything" },
        { id: "name", type: "text", label: "Name" },
        { id: "kids", type: "group", label: "Kids", fields: [{ id: "kid_doc", type: "file", label: "Doc" }] },
      ]),
      f.draftUpdatedAt.toISOString(),
    );
    await forms.publish(editor, f.id, await forms.previewPublish(editor, f.id));
    const closed = await forms.create(editor, { title: "Closed", slug: "closed-form" });
    await forms.saveDraft(editor, closed.id, formInput([{ id: "proof", type: "file", label: "P" }]), closed.draftUpdatedAt.toISOString());
    await forms.publish(editor, closed.id, await forms.previewPublish(editor, closed.id));
    await forms.setClosed(editor, closed.id, true);
  });
  afterAll(async () => {
    await h?.drop();
    await drop?.();
  });

  const up = (over: Partial<Parameters<typeof svc.upload>[0]>) =>
    svc.upload({ slug: "proof-form", fieldId: "proof", name: "pay.pdf", type: "application/pdf", bytes: PDF, ...over });
  async function code(p: Promise<unknown>): Promise<UploadErrorCode | undefined> {
    try {
      await p;
    } catch (e) {
      if (e instanceof UploadError) return e.code;
      throw e;
    }
    return undefined;
  }

  it("stores an accepted file, unattached, and returns its reference", async () => {
    const ref = await up({});
    expect(ref).toMatchObject({ name: "pay.pdf", size: PDF.length, mimeType: "application/pdf" });
    const row = await svc.findUnattached((await h.db.select().from(tables.forms).where(eq(tables.forms.slug, "proof-form")))[0]!.id, ref.fileId);
    expect(row).toMatchObject({ fieldId: "proof", responseId: null, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(await svc.findUnattached("frm_other", ref.fileId)).toBe(null);
  });

  it("takes files for fields inside repeating groups too", async () => {
    expect((await up({ fieldId: "kid_doc", name: "a.png", type: "image/png", bytes: PNG })).mimeType).toBe("image/png");
  });

  it("refuses what the form doesn't allow", async () => {
    expect(await code(up({ slug: "nope-form" }))).toBe("form_unavailable");
    expect(await code(up({ slug: "closed-form" }))).toBe("form_unavailable");
    expect(await code(up({ fieldId: "name" }))).toBe("not_a_file_field");
    expect(await code(up({ fieldId: "missing" }))).toBe("not_a_file_field");
    expect(await code(up({ bytes: new Uint8Array() }))).toBe("empty");
    expect(await code(up({ bytes: new Uint8Array(2000).fill(1) }))).toBe("too_big");
    expect(await code(up({ name: "notes.txt", type: "text/plain", bytes: new TextEncoder().encode("hi") }))).toBe("wrong_type");
  });

  it("refuses files whose content doesn't match their type", async () => {
    const exe = new TextEncoder().encode("MZ\x90\x00 not a pdf");
    expect(await code(up({ bytes: exe }))).toBe("content_mismatch");
    expect(await code(up({ name: "photo.jpg", type: "application/octet-stream", bytes: exe }))).toBe("content_mismatch");
    // A real PDF that the browser mislabels is stored as what it is.
    expect((await up({ name: "scan", type: "application/octet-stream" })).mimeType).toBe("application/pdf");
    // Unknown types are kept as claimed when the field allows anything.
    expect((await up({ fieldId: "anything", name: "notes.txt", type: "text/plain; charset=utf-8", bytes: new TextEncoder().encode("hi") })).mimeType).toBe("text/plain");
    expect((await up({ fieldId: "anything", name: "x", type: "bogus", bytes: new TextEncoder().encode("hi") })).mimeType).toBe("application/octet-stream");
  });

  it("removes unattached uploads after a day", async () => {
    const before = (await h.db.select().from(tables.files)).length;
    const [one] = await h.db.select().from(tables.files);
    expect(await counted()).toBe((await h.db.select().from(tables.files)).reduce((n, f) => n + f.size, 0));
    expect(await storage.getObject(one!.storageKey)).not.toBeNull();
    expect(await svc.removeUnattached(24 * 3_600_000)).toBe(0);
    expect(await svc.removeUnattached(0, new Date(Date.now() + 1000))).toBe(before);
    expect(await h.db.select().from(tables.files)).toEqual([]);
    expect(await counted()).toBe(0);
    expect(await storage.getObject(one!.storageKey)).toBeNull();
  });

  it("keeps files over a plan's limit, or when usage can't be reported, and puts the count right", async () => {
    const told: string[] = [];
    const outbox = { overLimit: async (workspaceId: string, metric: string) => void told.push(`${workspaceId} ${metric}`) } as unknown as Outbox;
    const input = { slug: "proof-form", fieldId: "proof", name: "a.pdf", type: "application/pdf", bytes: PDF };
    await createUploadService({ db: h.db, storage, billing: createMemoryBilling({ limits: { "docket.storage_bytes": 1 } }), outbox }).upload(input);
    expect(told).toEqual(["wsp_dev storage"]);
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    const away = { ...billing, recordUsage: () => Promise.reject(new Error("Billing is away.")) };
    await createUploadService({ db: h.db, storage, billing: away }).upload(input);
    expect(quiet).toHaveBeenCalledOnce();
    quiet.mockRestore();
    expect(await counted()).toBe(0);
    await recountStorage(h.db, billing);
    expect(await counted()).toBe(2 * PDF.length);
    await h.db.delete(tables.files);
    await recountStorage(h.db, billing);
    expect(await counted()).toBe(0);
  });
});
