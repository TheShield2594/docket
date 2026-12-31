"use server";

import type { SaveDraftResult } from "@platform/docket/ui/builder";
import type { FormDefinition, Section } from "@platform/docket/schema";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { messageOf, requireSession } from "@/lib/guard";
import { blocks } from "@/lib/platform";

const text = (data: FormData, key: string) => String(data.get(key) ?? "");

/** Keeps a section from the builder. Problems come back rather than thrown, so nothing typed is lost. */
export async function keepBlock(block: { name: string; description: string; section: Section }): Promise<{ ok: true } | { ok: false; message: string }> {
  const session = await requireSession();
  try {
    await blocks().create(session, block);
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
  revalidatePath("/docket/blocks");
  return { ok: true };
}

export async function renameBlock(id: string, data: FormData): Promise<{ error?: string } | void> {
  const session = await requireSession();
  try {
    await blocks().rename(session, id, { name: text(data, "name"), description: text(data, "description") });
  } catch (e) {
    return { error: messageOf(e) };
  }
  revalidatePath("/docket/blocks");
}

/** The builder's save, of the one section there is. */
export async function saveBlock(id: string, definition: FormDefinition, updatedAt: string): Promise<SaveDraftResult> {
  const session = await requireSession();
  try {
    const row = await blocks().saveSection(session, id, definition?.pages?.[0]?.sections?.[0], updatedAt);
    revalidatePath("/docket/blocks");
    return { ok: true, draftUpdatedAt: row.updatedAt.toISOString(), errors: [], warnings: [] };
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
}

export async function deleteBlock(id: string) {
  const session = await requireSession();
  try {
    await blocks().remove(session, id);
  } catch (e) {
    redirect(`/docket/blocks?error=${encodeURIComponent(messageOf(e))}`);
  }
  redirect(`/docket/blocks?notice=${encodeURIComponent("Block deleted. Forms it was put in keep their copies.")}`);
}
