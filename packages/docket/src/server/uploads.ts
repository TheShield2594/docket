/**
 * Respondent file uploads. No account is needed. A file is stored as soon as
 * it's chosen and is "unattached" until a response that refers to it is
 * submitted; unattached files are removed after a day.
 */
import { createHash } from "node:crypto";
import { newId } from "@platform/core";
import type { Billing } from "@platform/billing";
import type { Database } from "@platform/db";
import { cleanFileName, isKnownType, sniffType, typeOfExtension, type Storage } from "@platform/storage";
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { accepts } from "../engine/check";
import type { FileField } from "../schema/fields";
import type { FileRef } from "../schema/response";
import { indexForm } from "../schema/structure";
import { files, formVersions } from "./db/schema";
import { findPublishedForm } from "./forms";
import type { Outbox } from "./outbox";

/** Hard ceiling whatever a form says, to protect the server. */
export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
/** How many are deleted at a time. */
const FILE_BATCH = 100;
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
  /** For changing a response sent on an earlier version, whose questions these are. */
  version?: number | undefined;
  name: string;
  /** The browser's claimed type. Checked against the content where possible. */
  type: string;
  bytes: Uint8Array;
}

/** Says how much is really stored, as counting along the way can go wrong. */
export async function recountStorage(db: Database, billing: Billing): Promise<void> {
  const { rows } = await db.execute<{ id: string; bytes: number }>(sql`
    SELECT workspace_id AS id, sum(size)::float8 AS bytes FROM (SELECT workspace_id, size FROM docket_files UNION ALL SELECT DISTINCT workspace_id, 0 FROM docket_forms) AS f GROUP BY 1`);
  for (const w of rows) await billing.setUsage(w.id, "docket", "storage_bytes", w.bytes);
}

export function createUploadService({ db, storage, billing, outbox }: { db: Database; storage: Storage; billing: Billing; /** Tells the workspace it's over its limit. */ outbox?: Outbox | undefined }) {
  /** Usage is only ever reported: it never stops a file being kept or deleted. */
  async function count(workspaceId: string, bytes: number): Promise<void> {
    try {
      const { overLimit } = bytes >= 0 ? await billing.recordUsage(workspaceId, "docket", "storage_bytes", bytes) : await billing.releaseUsage(workspaceId, "docket", "storage_bytes", -bytes);
      if (overLimit && bytes > 0) await outbox?.overLimit(workspaceId, "storage");
    } catch (e) {
      console.error("Couldn't report storage used:", e);
    }
  }

  return {
    async upload(input: UploadInput): Promise<FileRef> {
      const form = await findPublishedForm(db, input.slug);
      if (!form || form.closed) throw new UploadError("form_unavailable", "This form isn't taking responses.");
      let { definition } = form;
      if (input.version !== undefined && input.version !== form.version) {
        const [older] = await db.select({ definition: formVersions.definition }).from(formVersions).where(and(eq(formVersions.formId, form.id), eq(formVersions.version, input.version)));
        if (!older) throw new UploadError("form_unavailable", "This form isn't taking responses.");
        definition = older.definition;
      }
      const entry = indexForm(definition).fields.get(input.fieldId);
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
      await count(form.workspaceId, input.bytes.length);
      return { fileId: id, name, size: input.bytes.length, mimeType };
    },

    /** Removes uploads never attached to a response, older than `olderThanMs` (default a day). */
    async removeUnattached(olderThanMs = 24 * 3_600_000, now = new Date()): Promise<number> {
      const cutoff = new Date(now.getTime() - olderThanMs);
      let removed = 0;
      const freed = new Map<string, number>();
      let failed: unknown;
      for (let last = ""; ; ) {
        const { ids, left } = await db.transaction(async (tx) => {
          // Locked, so that nobody can send a response with one while it's going.
          const stale = await tx
            .select({ id: files.id, storageKey: files.storageKey, size: files.size, workspaceId: files.workspaceId })
            .from(files)
            .where(and(isNull(files.responseId), lt(files.createdAt, cutoff), gt(files.id, last)))
            .orderBy(files.id)
            .limit(FILE_BATCH)
            .for("update");
          const done = await Promise.allSettled(stale.map((f) => storage.deleteObject(f.storageKey)));
          // One that storage can't delete now keeps its record, and is tried again next time.
          const left = stale.filter((_, i) => done[i]!.status === "fulfilled");
          const gone = left.map((f) => f.id);
          failed ??= done.find((d) => d.status === "rejected")?.reason;
          if (gone.length) await tx.delete(files).where(inArray(files.id, gone));
          removed += gone.length;
          return { ids: stale.map((f) => f.id), left };
        });
        for (const f of left) freed.set(f.workspaceId, (freed.get(f.workspaceId) ?? 0) + f.size);
        if (ids.length < FILE_BATCH) break;
        last = ids.at(-1)!;
      }
      for (const [workspaceId, bytes] of freed) await count(workspaceId, -bytes);
      if (failed) throw failed;
      return removed;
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
