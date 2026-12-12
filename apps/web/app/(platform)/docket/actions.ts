"use server";

import type { Issue } from "@platform/docket/schema";
import { FormError } from "@platform/docket/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { messageOf, requireSession } from "@/lib/guard";
import { formsService } from "@/lib/platform";

const text = (data: FormData, key: string) => String(data.get(key) ?? "");
const back = (formId: string, kind: "notice" | "error", message: string) => `/docket/forms/${formId}?${kind}=${encodeURIComponent(message)}`;

export async function createForm(data: FormData) {
  const session = await requireSession();
  let id: string;
  try {
    id = (await formsService().create(session, { title: text(data, "title") })).id;
  } catch (e) {
    redirect(`/docket?error=${encodeURIComponent(messageOf(e))}`);
  }
  redirect(`/docket/forms/${id}`);
}

export async function importForm(data: FormData) {
  const session = await requireSession();
  const file = data.get("file");
  if (!(file instanceof File) || file.size === 0) redirect(`/docket?error=${encodeURIComponent("Choose a .json file to import.")}`);
  if (file.size > 2_000_000) redirect(`/docket?error=${encodeURIComponent("That file is over 2 MB, which is too big for a form definition.")}`);
  let id: string;
  try {
    id = (await formsService().importJson(session, await file.text())).id;
  } catch (e) {
    redirect(`/docket?error=${encodeURIComponent(messageOf(e))}`);
  }
  redirect(`/docket/forms/${id}?notice=${encodeURIComponent("Imported as a draft. Review it, then publish.")}`);
}

export interface DraftState {
  json: string;
  draftUpdatedAt: string;
  message: string | null;
  errors: Issue[];
  warnings: Issue[];
}

/** Used with useActionState, so the text stays in the editor when saving fails. */
export async function saveDraft(formId: string, prev: DraftState, data: FormData): Promise<DraftState> {
  const session = await requireSession();
  const json = text(data, "json");
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (e) {
    return { ...prev, json, message: `That isn't valid JSON: ${(e as Error).message}`, errors: [], warnings: [] };
  }
  try {
    const saved = await formsService().saveDraft(session, formId, parsed, text(data, "draftUpdatedAt"));
    revalidatePath(`/docket/forms/${formId}`);
    return {
      json: JSON.stringify(saved.draft, null, 2),
      draftUpdatedAt: saved.draftUpdatedAt.toISOString(),
      message: saved.errors.length ? "Saved. Fix the problems below before publishing." : "Saved.",
      errors: saved.errors,
      warnings: saved.warnings,
    };
  } catch (e) {
    const issues = e instanceof FormError ? e.issues : [];
    return { ...prev, json, message: messageOf(e), errors: issues, warnings: [] };
  }
}

export async function publishForm(formId: string, data: FormData) {
  const session = await requireSession();
  const basedOn = text(data, "basedOnVersion");
  let version: number;
  try {
    ({ version } = await formsService().publish(session, formId, {
      draftUpdatedAt: text(data, "draftUpdatedAt"),
      basedOnVersion: basedOn === "" ? null : Number(basedOn),
    }));
  } catch (e) {
    redirect(back(formId, "error", messageOf(e)));
  }
  revalidatePath("/docket");
  redirect(back(formId, "notice", `Version ${version} is live.`));
}

export async function setClosed(formId: string, closed: boolean) {
  const session = await requireSession();
  try {
    await formsService().setClosed(session, formId, closed);
  } catch (e) {
    redirect(back(formId, "error", messageOf(e)));
  }
  redirect(back(formId, "notice", closed ? "The form is closed. Its link now says it isn't taking responses." : "The form is open again."));
}

export async function changeSlug(formId: string, data: FormData) {
  const session = await requireSession();
  try {
    await formsService().changeSlug(session, formId, text(data, "slug").trim().toLowerCase());
  } catch (e) {
    redirect(back(formId, "error", messageOf(e)));
  }
  redirect(back(formId, "notice", "Link changed. The old link no longer works."));
}

export async function deleteForm(formId: string, data: FormData) {
  const session = await requireSession();
  if (data.get("confirm") !== "yes") redirect(back(formId, "error", "Tick the box to confirm you want to delete this form."));
  try {
    await formsService().remove(session, formId);
  } catch (e) {
    redirect(back(formId, "error", messageOf(e)));
  }
  redirect(`/docket?notice=${encodeURIComponent("Form deleted.")}`);
}
