import type { Database } from "@platform/db";
import { and, eq, isNull } from "drizzle-orm";
import type { FormDefinition } from "../schema/form";
import type { ResponseData } from "../schema/response";
import { indexForm } from "../schema/structure";
import { formVersions, responses } from "./db/schema";

/** The first one or two short text answers, joined: usually the respondent's name. */
export function summarise(def: FormDefinition | undefined, data: ResponseData): string {
  if (!def) return "";
  const parts: string[] = [];
  for (const [id, entry] of indexForm(def).fields) {
    if (entry.group || entry.field.type !== "text") continue;
    const v = data[id];
    if (typeof v === "string" && v.trim()) parts.push(v.trim());
    if (parts.length === 2) break;
  }
  return parts.join(" ").slice(0, 120);
}

/** Works out the summaries of responses from before they were stored. Quick when there are none. */
export async function fillSummaries(db: Database, batch = 500): Promise<number> {
  let done = 0;
  for (;;) {
    const rows = await db
      .select({ id: responses.id, data: responses.data, definition: formVersions.definition })
      .from(responses)
      .innerJoin(formVersions, and(eq(formVersions.formId, responses.formId), eq(formVersions.version, responses.formVersion)))
      .where(and(eq(responses.state, "submitted"), isNull(responses.summary)))
      .limit(batch);
    // Only if nobody has changed it meanwhile, which stores one.
    for (const r of rows) await db.update(responses).set({ summary: summarise(r.definition, r.data) }).where(and(eq(responses.id, r.id), isNull(responses.summary)));
    done += rows.length;
    if (rows.length < batch) return done;
  }
}
