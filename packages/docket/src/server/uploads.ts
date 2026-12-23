/**
 * Respondent file uploads. No account is needed. A file is stored as soon as
 * it's chosen and is "unattached" until a response that refers to it is
 * submitted; unattached files are removed after a day.
 */
import { createHash } from "node:crypto";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { cleanFileName, isKnownType, sniffType, typeOfExtension, type Storage } from "@platform/storage";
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

export { cleanFileName, sniffType };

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
      const expected = isKnownType(claimed) ? claimed : typeOfExtension(ext);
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
