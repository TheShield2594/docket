"use server";

import { FormError } from "@platform/docket/server";
import type { SaveDraftResult } from "@platform/docket/ui/builder";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { messageOf, requireSession } from "@/lib/guard";
import { blocks, docketMail, formsService } from "@/lib/platform";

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
  const json = await file.text();
  try {
    id = (await formsService().importJson(session, json)).id;
  } catch (e) {
    redirect(`/docket?error=${encodeURIComponent(messageOf(e))}`);
  }
  let also = "";
  const { blocks: inFile } = JSON.parse(json) as { blocks?: unknown };
  try {
    const added = inFile === undefined ? 0 : await blocks().importAll(session, inFile);
    if (added) also = ` ${added} ${added === 1 ? "block was" : "blocks were"} added too.`;
  } catch (e) {
    also = ` The blocks in the file weren't added: ${messageOf(e)}`;
  }
  redirect(`/docket/forms/${id}?notice=${encodeURIComponent(`Imported as a draft. Review it, then publish.${also}`)}`);
}

/** The builder's save. Returns problems instead of throwing, so the builder keeps the edits on screen. */
export async function saveDraftDefinition(formId: string, definition: unknown, draftUpdatedAt: string): Promise<SaveDraftResult> {
  const session = await requireSession();
  try {
    const saved = await formsService().saveDraft(session, formId, definition, draftUpdatedAt);
    revalidatePath(`/docket/forms/${formId}`);
    return { ok: true, draftUpdatedAt: saved.draftUpdatedAt.toISOString(), errors: saved.errors, warnings: saved.warnings };
  } catch (e) {
    return { ok: false, message: messageOf(e), errors: e instanceof FormError ? e.issues : undefined };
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

export type LinkResult = { ok: true; path: string } | { ok: false; message: string; refused?: string[] };

/** Makes a link with these answers filled in. Errors come back rather than thrown, so what was typed stays. */
export async function makePrefilledLink(formId: string, answers: Record<string, string>): Promise<LinkResult> {
  const session = await requireSession();
  try {
    const made = await formsService().prefillLink(session, formId, answers);
    return made.ok ? made : { ok: false, message: "The form doesn't accept some of these answers.", refused: made.refused };
  } catch (e) {
    return { ok: false, message: messageOf(e) };
  }
}

/** The signing key, only when someone asks to see it. */
export async function showPrefillKey(formId: string): Promise<string> {
  return formsService().prefillKey(await requireSession(), formId);
}

export async function replacePrefillKey(formId: string) {
  const session = await requireSession();
  try {
    await formsService().replacePrefillKey(session, formId);
  } catch (e) {
    redirect(back(formId, "error", messageOf(e)));
  }
  redirect(back(formId, "notice", "The form has a new key. Links signed with the old one no longer fill anything in."));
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

export async function setWatchers(formId: string, data: FormData) {
  const session = await requireSession();
  try {
    const mail = docketMail();
    for (const w of (await mail?.watchers(session, formId)) ?? []) {
      const mode = text(data, w.userId);
      if (data.has(w.userId) && mode !== (w.mode ?? "")) await mail!.watch(session, formId, w.userId, mode === "each" || mode === "daily" ? mode : null);
    }
  } catch (e) {
    redirect(back(formId, "error", messageOf(e)));
  }
  redirect(back(formId, "notice", "Saved who's emailed about new responses."));
}

/** For the admin who asks, and nobody else. */
export async function setLimitMail(on: boolean) {
  await docketMail()?.setLimitMail(await requireSession(), on);
  revalidatePath("/docket");
}
