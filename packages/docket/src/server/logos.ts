/**
 * Logos for forms' themes. Every one is drawn again as a PNG or JPEG before
 * it's kept, SVGs too: what's served, and put in emails, is never the file
 * someone uploaded, so nothing hidden in it goes any further.
 */
import { createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import type { Auth, Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import type { Storage } from "@platform/storage";
import { and, eq, gt, inArray, lt, sql } from "drizzle-orm";
import type { FormDefinition } from "../schema/form";
import { forms, logos } from "./db/schema";

export const MAX_LOGO_BYTES = 512 * 1024;
/** Twice the size it's ever shown at, for sharp screens. */
const BOX = { width: 800, height: 160 };
const KINDS = ["png", "jpeg", "webp", "svg"];
/** Beyond this a picture is a way to use up memory. */
const MAX_PIXELS = 40_000_000;
const KEEP_MS = 24 * 3_600_000;
const BATCH = 100;

export class LogoError extends Error {
  override name = "LogoError";
}

export interface Logo {
  fileId: string;
  width: number;
  height: number;
}

/** The picture drawn again, small enough and without anything but its pixels. */
export async function drawLogo(bytes: Uint8Array): Promise<{ bytes: Uint8Array; mimeType: "image/png" | "image/jpeg"; width: number; height: number }> {
  if (bytes.length > MAX_LOGO_BYTES) throw new LogoError("That logo is bigger than 512 KB. Choose a smaller one.");
  const { default: sharp } = await import("sharp");
  const wrong = () => new LogoError("Choose a PNG, JPEG, WebP or SVG picture that opens on your computer.");
  try {
    const input = Buffer.from(bytes);
    const about = await sharp(input, { limitInputPixels: MAX_PIXELS }).metadata();
    if (!KINDS.includes(about.format)) throw wrong();
    const svg = about.format === "svg";
    // An SVG has no size of its own to lose, so it's drawn at the size it's wanted.
    const density = svg ? Math.min(2400, Math.max(1, 72 * Math.min(BOX.width / about.width, BOX.height / about.height))) : undefined;
    const drawn = sharp(input, { limitInputPixels: MAX_PIXELS, ...(density ? { density } : {}) })
      .timeout({ seconds: 10 })
      .autoOrient()
      .resize({ ...BOX, fit: "inside", withoutEnlargement: true });
    const jpeg = about.format === "jpeg";
    const { data, info } = await (jpeg ? drawn.jpeg({ quality: 90 }) : drawn.png()).toBuffer({ resolveWithObject: true });
    return { bytes: data, mimeType: jpeg ? "image/jpeg" : "image/png", width: info.width, height: info.height };
  } catch {
    // Whatever it said is about the inside of the file, which helps nobody.
    throw wrong();
  }
}

/** The logos that drafts and published versions use. Versions never change, so neither does what they need. */
const USED = sql`(
  SELECT draft -> 'theme' -> 'logo' ->> 'fileId' FROM docket_forms WHERE draft -> 'theme' ? 'logo'
  UNION SELECT definition -> 'theme' -> 'logo' ->> 'fileId' FROM docket_form_versions WHERE definition -> 'theme' ? 'logo')`;

/** A form's logo as it goes in an email, or null if it has none. */
export async function logoFor(db: Database, storage: Storage, definition: FormDefinition): Promise<{ mimeType: string; bytes: Uint8Array } | null> {
  const id = definition.theme.logo?.fileId;
  const [row] = id ? await db.select().from(logos).where(eq(logos.id, id)) : [];
  const found = row && (await storage.getObject(row.storageKey));
  return found ? { mimeType: row.mimeType, bytes: await buffer(found.body) } : null;
}

/** Removes logos that no draft or published version has used for a day. */
export async function removeUnusedLogos(db: Database, storage: Storage, now = new Date()): Promise<number> {
  const cutoff = new Date(now.getTime() - KEEP_MS);
  let removed = 0;
  for (let last = ""; ; ) {
    const seen = await db.transaction(async (tx) => {
      // Locked first and looked up after, so that a draft being saved with one either has it or finds it gone.
      const old = await tx
        .select({ id: logos.id, storageKey: logos.storageKey })
        .from(logos)
        .where(and(lt(logos.createdAt, cutoff), gt(logos.id, last)))
        .orderBy(logos.id)
        .limit(BATCH)
        .for("update", { skipLocked: true });
      if (!old.length) return [];
      const ids = old.map((l) => l.id);
      const unused = await tx.select({ id: logos.id }).from(logos).where(and(inArray(logos.id, ids), sql`NOT (${logos.id} IN ${USED})`));
      const going = old.filter((l) => unused.some((u) => u.id === l.id));
      for (const l of going) await storage.deleteObject(l.storageKey);
      if (going.length) await tx.delete(logos).where(inArray(logos.id, going.map((l) => l.id)));
      removed += going.length;
      return ids;
    });
    if (seen.length < BATCH) return removed;
    last = seen.at(-1)!;
  }
}

export function createLogos({ db, auth, storage }: { db: Database; auth: Auth; storage: Storage }) {
  const open = async (row: { storageKey: string; mimeType: string } | undefined) => {
    const found = row && (await storage.getObject(row.storageKey));
    return found ? { body: found.body, mimeType: row.mimeType } : null;
  };
  return {
    /** Keeps a logo for the workspace's forms. The same picture twice is the same logo. */
    async add(session: Session | null, bytes: Uint8Array): Promise<Logo> {
      auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "editor");
      const { workspaceId } = session!;
      const drawn = await drawLogo(bytes);
      const sha256 = createHash("sha256").update(drawn.bytes).digest("hex");
      const id = newId("lgo");
      const storageKey = `docket/${workspaceId}/${id.toLowerCase()}`;
      await storage.putObject(storageKey, drawn.bytes, { mimeType: drawn.mimeType, size: drawn.bytes.length });
      let kept: string | undefined;
      try {
        const [row] = await db
          .insert(logos)
          .values({ id, workspaceId, storageKey, mimeType: drawn.mimeType, size: drawn.bytes.length, sha256 })
          // Chosen again, so it isn't due to be cleaned up.
          .onConflictDoUpdate({ target: [logos.workspaceId, logos.sha256], set: { createdAt: new Date() } })
          .returning({ id: logos.id });
        kept = row!.id;
      } finally {
        if (kept !== id) await storage.deleteObject(storageKey);
      }
      return { fileId: kept, width: drawn.width, height: drawn.height };
    },

    /** For the builder, before anything is published. */
    async forOwner(session: Session | null, id: string) {
      auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "viewer");
      const [row] = await db.select().from(logos).where(and(eq(logos.id, id), eq(logos.workspaceId, session!.workspaceId)));
      return open(row);
    },

    /** For anyone, if a published version of the form uses it. */
    async forForm(slug: string, id: string) {
      const [row] = await db
        .select({ storageKey: logos.storageKey, mimeType: logos.mimeType })
        .from(logos)
        .innerJoin(forms, and(eq(forms.workspaceId, logos.workspaceId), eq(forms.slug, slug)))
        .where(and(eq(logos.id, id), sql`EXISTS (SELECT 1 FROM docket_form_versions v WHERE v.form_id = ${forms.id} AND v.definition -> 'theme' -> 'logo' ->> 'fileId' = ${logos.id})`));
      return open(row);
    },
  };
}
export type Logos = ReturnType<typeof createLogos>;
