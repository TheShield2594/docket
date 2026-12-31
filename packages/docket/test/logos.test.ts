import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { createLocalStorage } from "@platform/storage";
import sharp from "sharp";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FONTS_CSS, FORM_FONTS, formFont } from "../src/schema";
import { createFormService, createLogos, createOutbox, createResponseService, findPublishedForm, LogoError, runCleanup, tables, type OutboxOptions } from "../src/server";
import { drawLogo } from "../src/server/logos";
import { themeStyle } from "../src/ui/renderer";
import { form, formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const svg = (inside: string, attrs = 'width="200" height="50"') => new TextEncoder().encode(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" ${attrs}>${inside}</svg>`);
const colourAt = async (png: Uint8Array, x: number, y: number) => {
  const { data, info } = await sharp(Buffer.from(png)).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  return [...data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4)];
};
const picture = (background: string, width = 40, height = 20) => sharp({ create: { width, height, channels: 3, background } });

describe("drawing a logo", () => {
  it("makes any kind a plain picture, small enough", async () => {
    expect(await drawLogo(svg('<rect width="200" height="50" fill="#f00"/>'))).toMatchObject({ mimeType: "image/png", width: 640, height: 160 });
    expect(await drawLogo(await picture("#00f", 2000, 1000).jpeg().toBuffer())).toMatchObject({ mimeType: "image/jpeg", width: 320, height: 160 });
    expect(await drawLogo(await picture("#00f").webp().toBuffer())).toMatchObject({ mimeType: "image/png", width: 40, height: 20 });
  });

  it("leaves nothing of what was hidden in one", async () => {
    const withNote = await picture("#00f").withExif({ IFD0: { Copyright: "secret-note" } }).jpeg().toBuffer();
    expect(withNote.toString("latin1")).toContain("secret-note");
    expect(Buffer.from((await drawLogo(withNote)).bytes).toString("latin1")).not.toContain("secret-note");
  });

  it("runs, loads and reads nothing an SVG asks for", async () => {
    const dir = await mkdtemp(join(tmpdir(), "logo-"));
    const file = join(dir, "private.png");
    await writeFile(file, await picture("#f00", 200, 50).png().toBuffer());
    try {
      const evil = svg(`<script>alert(1)</script><style>@import url("file://${dir}/x.css");</style><rect width="200" height="50" fill="#0f0" onload="alert(1)"/>
        <image xlink:href="file://${file}" width="200" height="50"/><image href="http://127.0.0.1:9/x.png" width="200" height="50"/>
        <use href="file://${file}#a"/><foreignObject width="200" height="50"><body xmlns="http://www.w3.org/1999/xhtml"><iframe src="http://127.0.0.1:9"/></body></foreignObject>`);
      const drawn = await drawLogo(evil);
      expect(Buffer.from(drawn.bytes).subarray(1, 4).toString()).toBe("PNG");
      expect(Buffer.from(drawn.bytes).toString("latin1")).not.toMatch(/script|alert|127\.0\.0\.1|private/);
      // Still green: the red file on disk wasn't drawn over it.
      expect(await colourAt(drawn.bytes, 20, 20)).toEqual([0, 255, 0, 255]);
      const entity = new TextEncoder().encode(`<?xml version="1.0"?><!DOCTYPE svg [<!ENTITY x SYSTEM "file://${file}">]><svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><text>&x;</text></svg>`);
      await drawLogo(entity).then((d) => expect(d.mimeType).toBe("image/png"), (e) => expect(e).toBeInstanceOf(LogoError));
    } finally {
      await rm(dir, { recursive: true });
    }
  });

  it("refuses what isn't a picture it knows, or is too big", async () => {
    for (const bad of [new TextEncoder().encode("<html><script>1</script></html>"), new Uint8Array(0), await picture("#00f").gif().toBuffer(), await picture("#00f").tiff().toBuffer(), new Uint8Array(512 * 1024 + 1)]) await expect(drawLogo(bad)).rejects.toThrow(LogoError);
  });
});

describe("fonts", () => {
  const dir = new URL("../../../apps/web/public", import.meta.url).pathname;
  const css = readFileSync(join(dir, FONTS_CSS), "utf8");
  it("are all here, with their licences, and nowhere else", () => {
    for (const f of FORM_FONTS) {
      expect(existsSync(join(dir, f.file))).toBe(true);
      expect(css).toContain(`url(${f.file.split("/").pop()})`);
      expect(css).toContain(`font-family: ${f.family.split(",")[0]};`);
      expect(readFileSync(join(dir, `fonts/${f.id}.LICENSE.txt`), "utf8")).toContain("SIL Open Font License");
    }
    for (const [, url] of css.matchAll(/url\(([^)]+)\)/g)) expect(existsSync(join(dir, "fonts", url!))).toBe(true);
    expect(css.match(/font-display: swap/g)).toHaveLength(css.match(/@font-face/g)!.length);
  });
  it("fall back to the reader's own", () => {
    expect(formFont("comic")).toBeUndefined();
    const of = (font: string) => themeStyle(form([], { theme: { font } }).theme)["--dk-font"];
    expect(of("inter")).toContain('"Inter"');
    expect(of("comic")).toBe(of("system"));
  });
});

const h = (await testDb()) as TestDb;
describe.skipIf(!h)("logos on forms", () => {
  let dir: string;
  let storage: ReturnType<typeof createLocalStorage>;
  let logos: ReturnType<typeof createLogos>;
  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), "logos-"));
    storage = createLocalStorage({ root: dir, secret: "s".repeat(32), urlBase: "/x" });
    logos = createLogos({ db: h.db, auth, storage });
  });
  afterAll(async () => {
    await rm(dir, { recursive: true });
    await h.drop();
  });
  const outsider = { user: { id: "usr_other", name: "Other", email: "o@example.test" }, workspaceId: "wsp_other", role: "admin" as const };
  const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, outsider], env: "test" });
  const [admin, editor, viewer, other] = ["usr_dev_maria", "usr_dev_james", "usr_dev_lena", "usr_other"].map((id) => auth.sessionFromCookie(auth.signIn(id))!);
  const formsSvc = createFormService({ db: h.db, auth });
  const kept = async () => (await h.db.select().from(tables.logos)).map((l) => l.id);
  const add = async (colour: string) => (await logos.add(editor!, await picture(colour).png().toBuffer())).fileId;
  const later = () => new Date(Date.now() + 25 * 3_600_000);

  let n = 0;
  async function make(logo: object | undefined, publish: boolean, extra: object = {}) {
    const slug = `logo-${++n}`;
    const f = await formsSvc.create(editor!, { title: "T", slug });
    const { draftUpdatedAt } = await formsSvc.saveDraft(editor!, f.id, formInput([{ id: "email", type: "email", label: "Email" }], { ...extra, ...(logo ? { theme: { logo } } : {}) } as Parameters<typeof formInput>[1]), f.draftUpdatedAt.toISOString());
    if (publish) await formsSvc.publish(editor!, f.id, await formsSvc.previewPublish(editor!, f.id));
    return { id: f.id, slug, draftUpdatedAt };
  }

  it("keeps the same picture once, for people who can edit", async () => {
    const a = await add("#111");
    expect(await add("#111")).toBe(a);
    expect(await add("#222")).not.toBe(a);
    await expect(logos.add(viewer!, await picture("#333").png().toBuffer())).rejects.toThrow();
    expect((await logos.forOwner(viewer!, a))!.mimeType).toBe("image/png");
    expect(await logos.forOwner(other!, a)).toBeNull();
  });

  it("shows one to anyone only once it's published, on its own form", async () => {
    const id = await add("#444");
    const draft = await make({ fileId: id, alt: "Acme" }, false);
    expect(await logos.forForm(draft.slug, id)).toBeNull();
    const live = await make({ fileId: id, alt: "Acme" }, true);
    expect((await buffer((await logos.forForm(live.slug, id))!.body)).length).toBeGreaterThan(0);
    expect(await logos.forForm((await make(undefined, true)).slug, id)).toBeNull();
  });

  it("needs words, unless it's decorative, before publishing", async () => {
    const fileId = await add("#555");
    await expect(make({ fileId, alt: " " }, true)).rejects.toThrow();
    await make({ fileId, alt: "", decorative: true }, true);
  });

  it("won't save a draft with one that isn't here, nor import another workspace's", async () => {
    await expect(make({ fileId: "lgo_none", alt: "x" }, false)).rejects.toMatchObject({ code: "invalid_definition" });
    const fileId = await add("#666");
    const json = JSON.stringify(formInput([], { theme: { logo: { fileId, alt: "Acme" } } }));
    expect((await formsSvc.importJson(editor!, json)).draft.theme.logo?.fileId).toBe(fileId);
    expect((await formsSvc.importJson(other!, json)).draft.theme.logo).toBeUndefined();
  });

  it("cleans up what no form uses, and never what was published", async () => {
    await h.db.delete(tables.forms);
    await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now: later });
    expect(await kept()).toEqual([]);
    expect(await readdir(join(dir, "docket", editor!.workspaceId.toLowerCase())).catch(() => readdir(join(dir, "docket", editor!.workspaceId)))).toEqual([]);

    const [published, drafted, dropped, never] = [await add("#a00"), await add("#0a0"), await add("#00a"), await add("#aa0")];
    // Published, then taken off the draft and published again.
    const live = await make({ fileId: published, alt: "x" }, true);
    await formsSvc.saveDraft(editor!, live.id, formInput([{ id: "email", type: "email", label: "Email" }]), live.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor!, live.id, await formsSvc.previewPublish(editor!, live.id));
    await make({ fileId: drafted, alt: "x" }, false);
    const gone = await make({ fileId: dropped, alt: "x" }, false);
    await formsSvc.remove(admin!, gone.id);
    expect((await runCleanup({ db: h.db, storage, billing: createMemoryBilling() }))!.logos).toBe(0);
    expect((await runCleanup({ db: h.db, storage, billing: createMemoryBilling(), now: later }))!.logos).toBe(2);
    expect((await kept()).sort()).toEqual([published, drafted].sort());
    expect(await logos.forOwner(viewer!, never)).toBeNull();
  });

  it("goes inside emailed receipts", async () => {
    const sent: Parameters<OutboxOptions["mail"]["send"]>[0][] = [];
    const outbox = createOutbox({ db: h.db, auth, storage, baseUrl: "https://x.test", secret: "m".repeat(32), mail: { send: async (m) => (sent.push(m), { id: "1" }) } });
    const f = await make({ fileId: await add("#0aa"), alt: 'A "B"', width: 400, height: 80 }, true, { settings: { receipt: { email: { fieldId: "email" } } } });
    const out = await createResponseService({ db: h.db, billing: createMemoryBilling(), outbox }).submit((await findPublishedForm(h.db, f.slug))!, { answers: { email: "a@example.test" }, today: "2026-01-01" });
    expect(out.ok).toBe(true);
    await outbox.deliver();
    expect(sent[0]!.html).toContain('<img src="cid:logo" alt="A &#34;B&#34;" width="200" height="40">');
    expect(sent[0]!.pictures).toMatchObject([{ cid: "logo", mimeType: "image/png" }]);
  });
});
