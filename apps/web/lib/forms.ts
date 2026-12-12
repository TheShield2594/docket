import "server-only";
import { tables } from "@platform/docket/server";
import { and, desc, eq, isNotNull, sql } from "drizzle-orm";
import { db } from "./platform";

export interface FormListItem {
  id: string;
  slug: string;
  title: string;
  publishedVersion: number | null;
  closed: boolean;
  updatedAt: Date;
  responses: number;
}

/** A workspace's forms, most recently changed first, with submitted-response counts. */
export async function listForms(workspaceId: string): Promise<FormListItem[]> {
  const { forms, responses } = tables;
  return db()
    .select({
      id: forms.id,
      slug: forms.slug,
      title: sql<string>`${forms.draft} ->> 'title'`,
      publishedVersion: forms.publishedVersion,
      closed: forms.closed,
      updatedAt: forms.updatedAt,
      responses: sql<number>`(select count(*)::int from ${responses} where ${responses.formId} = ${forms.id} and ${responses.state} = 'submitted')`,
    })
    .from(forms)
    .where(eq(forms.workspaceId, workspaceId))
    .orderBy(desc(forms.updatedAt));
}

/**
 * The published definition behind a respondent link, or null. Missing,
 * unpublished and other-workspace forms all look the same from outside.
 */
export async function findPublishedForm(slug: string) {
  const { forms, formVersions } = tables;
  const [row] = await db()
    .select({ id: forms.id, closed: forms.closed, version: formVersions.version, definition: formVersions.definition })
    .from(forms)
    .innerJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, forms.publishedVersion)))
    .where(and(eq(forms.slug, slug), isNotNull(forms.publishedVersion)))
    .limit(1);
  return row ?? null;
}
