"use server";

import type { WebhookAttempt } from "@platform/docket/server";
import { revalidatePath } from "next/cache";
import { attempt, text } from "@/lib/actions";
import { messageOf, requireSession } from "@/lib/guard";
import { webhooks } from "@/lib/platform";

export type SecretResult = { secret?: string; error?: string };

const read = (data: FormData) => ({ url: text(data, "url"), events: data.getAll("event").map(String) });

export async function addWebhook(formId: string, data: FormData): Promise<SecretResult> {
  const session = await requireSession();
  try {
    const { secret } = await webhooks().create(session, formId, read(data));
    revalidatePath(`/docket/forms/${formId}/webhooks`);
    return { secret };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

export async function newWebhookSecret(id: string): Promise<SecretResult> {
  const session = await requireSession();
  try {
    return { secret: await webhooks().replaceSecret(session, id) };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

export const changeWebhook = async (id: string, data: FormData) => attempt((s) => webhooks().update(s, id, read(data)));
export const turnWebhook = async (id: string, on: boolean) => attempt((s) => webhooks().setEnabled(s, id, on));
export const removeWebhook = async (id: string) => attempt((s) => webhooks().remove(s, id));

/** Sends, and says how it went in a line. */
async function sending(run: () => Promise<WebhookAttempt>): Promise<{ said?: string; error?: string }> {
  try {
    const { status, ms, error } = await run();
    revalidatePath("/docket/forms/[formId]/webhooks", "page");
    return error ? { error } : { said: `It answered with ${status} after ${ms} ms.` };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
export async function testWebhook(id: string) {
  const session = await requireSession();
  return sending(() => webhooks().test(session, id));
}
export async function redeliver(deliveryId: string) {
  const session = await requireSession();
  return sending(() => webhooks().redeliver(session, deliveryId));
}
