/**
 * Respondent file uploads. No account is needed. A file is stored as soon as
 * it's chosen and is "unattached" until a response that refers to it is
 * submitted; unattached files are removed after a day.
 */
import { createHash } from "node:crypto";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import type { Storage } from "@platform/storage";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { accepts } from "../engine/check";
import type { FileField } from "../schema/fields";
import type { FileRef } from "../schema/response";
import { indexForm } from "../schema/structure";
import { files } from "./db/schema";
import { findPublishedForm } from "./forms";

/** Hard ceiling whatever a form says, to protect the server. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** Used when a file field doesn't set `maxSizeMb`. */
export const DEFAULT_MAX_SIZE_MB = 10;

export type UploadErrorCode = "form_unavailable" | "not_a_file_field" | "empty" | "too_big" | "wrong_type" | "content_mismatch";

export class UploadError extends Error {
  override name = "UploadError";
  constructor(
    readonly code: UploadErrorCode,
    message: string,
  ) {
    super(message);
  }
}

/** Well-known types identified by their first bytes. Anything claiming one of these must match. */
const SIGNATURES: { mime: string; test: (b: Uint8Array) => boolean }[] = [
  { mime: "application/pdf", test: (b) => ascii(b, 0, 5) === "%PDF-" },
  { mime: "image/png", test: (b) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((x, i) => b[i] === x) },
  { mime: "image/jpeg", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { mime: "image/gif", test: (b) => ascii(b, 0, 6) === "GIF87a" || ascii(b, 0, 6) === "GIF89a" },
  { mime: "image/webp", test: (b) => ascii(b, 0, 4) === "RIFF" && ascii(b, 8, 4) === "WEBP" },
];
const EXTENSION_TYPES: Record<string, string> = { pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };

function ascii(b: Uint8Array, start: number, length: number): string {
  return String.fromCharCode(...b.subarray(start, start + length));
}

/** The type the content really is, if it's one we recognise. */
export function sniffType(bytes: Uint8Array): string | null {
  return SIGNATURES.find((s) => s.test(bytes))?.mime ?? null;
}

/** A display name with no path, control characters or leading dots, at most 200 characters. */
export function cleanFileName(name: string): string {
  const base = name.split(/[\\/]/).pop() ?? "";
  const cleaned = base.replace(/[\u0000-\u001f\u007f<>:"|?*]/g, "").replace(/^\.+/, "").trim();
  if (!cleaned) return "file";
  if (cleaned.length <= 200) return cleaned;
  const dot = cleaned.lastIndexOf(".");
  const ext = dot > 0 && cleaned.length - dot <= 17 ? cleaned.slice(dot) : "";
  return cleaned.slice(0, 200 - ext.length) + ext;
}

export interface UploadInput {
  slug: string;
  fieldId: string;
  name: string;
  /** The browser's claimed type. Checked against the content where possible. */
  type: string;
  bytes: Uint8Array;
}

export function createUploadService({ db, storage }: { db: Database; storage: Storage }) {
  return {
    async upload(input: UploadInput): Promise<FileRef> {
      const form = await findPublishedForm(db, input.slug);
      if (!form || form.closed) throw new UploadError("form_unavailable", "This form isn't taking responses.");
      const entry = indexForm(form.definition).fields.get(input.fieldId);
      if (!entry || entry.field.type !== "file") throw new UploadError("not_a_file_field", "This question doesn't take files.");
      const field = entry.field as FileField;

      const name = cleanFileName(input.name);
      if (input.bytes.length === 0) throw new UploadError("empty", `"${name}" is empty. Choose another file.`);
      const maxMb = field.maxSizeMb ?? DEFAULT_MAX_SIZE_MB;
      const limit = Math.min(maxMb * 1024 * 1024, MAX_UPLOAD_BYTES);
      if (input.bytes.length > limit) {
        throw new UploadError("too_big", `"${name}" is bigger than ${Math.round((limit / 1024 / 1024) * 10) / 10} MB. Choose a smaller file.`);
      }

      const claimed = input.type.toLowerCase().split(";")[0]!.trim();
      const sniffed = sniffType(input.bytes);
      const ext = name.includes(".") ? name.split(".").pop()!.toLowerCase() : "";
      const expected = SIGNATURES.find((s) => s.mime === claimed)?.mime ?? EXTENSION_TYPES[ext];
      if (expected && sniffed !== expected) {
        throw new UploadError("content_mismatch", `"${name}" doesn't look like a ${ext ? `.${ext}` : claimed} file. It may be damaged; try saving it again.`);
      }
      const mimeType = sniffed ?? (/^[a-z]+\/[a-z0-9.+-]+$/.test(claimed) ? claimed : "application/octet-stream");
      if (field.accept?.length && !accepts(field.accept, { name, mimeType })) {
        throw new UploadError("wrong_type", `"${name}" isn't an accepted type. Upload ${field.accept.join(", ")}.`);
      }

      const id = newId("fil");
      const storageKey = `docket/${form.workspaceId}/${id.toLowerCase()}`;
      await storage.putObject(storageKey, input.bytes, { mimeType, size: input.bytes.length });
      try {
        await db.insert(files).values({
          id,
          workspaceId: form.workspaceId,
          formId: form.id,
          fieldId: field.id,
          storageKey,
          name,
          size: input.bytes.length,
          mimeType,
          sha256: createHash("sha256").update(input.bytes).digest("hex"),
        });
      } catch (e) {
        /* v8 ignore next 3 -- database failure after the write: don't leave the object behind */
        await storage.deleteObject(storageKey);
        throw e;
      }
      return { fileId: id, name, size: input.bytes.length, mimeType };
    },

    /** Removes uploads never attached to a response, older than `olderThanMs` (default a day). */
    async removeUnattached(olderThanMs = 24 * 3_600_000, now = new Date()): Promise<number> {
      const cutoff = new Date(now.getTime() - olderThanMs);
      const stale = await db
        .select({ id: files.id, storageKey: files.storageKey })
        .from(files)
        .where(and(isNull(files.responseId), lt(files.createdAt, cutoff)));
      for (const f of stale) await storage.deleteObject(f.storageKey);
      if (stale.length) await db.delete(files).where(inArray(files.id, stale.map((f) => f.id)));
      return stale.length;
    },

    /** An upload's record, if it belongs to the form and hasn't been attached yet. Used on submit. */
    async findUnattached(formId: string, fileId: string) {
      const [row] = await db
        .select()
        .from(files)
        .where(and(eq(files.id, fileId), eq(files.formId, formId), isNull(files.responseId)));
      return row ?? null;
    },
  };
}

export type UploadService = ReturnType<typeof createUploadService>;
