"use server";

import type { Provider } from "@platform/llm/model";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { attempt, text } from "@/lib/actions";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

export async function ask(data: FormData) {
  let id = "";
  const tz = await timeZone();
  const result = await attempt(async (s) => {
    id = await team().assistant.ask(s, text(data, "question"), tz);
    // Carries on after this page has been sent, even if it's closed. The answer is saved either way.
    after(() => team().assistant.answer(s, id));
  });
  if (result.error) return result;
  redirect(`/assistant/${id}`);
}

export async function stop(id: string) {
  return attempt((s) => team().assistant.stop(s, id));
}

export async function remove(id: string) {
  const result = await attempt((s) => team().assistant.remove(s, id));
  if (result.error) return result;
  redirect("/assistant");
}

export async function approve(draftId: string) {
  return attempt(async (s) => {
    const made = await team().assistant.approve(s, draftId);
    if (made.kind === "mail") after(() => team().mail.deliver().then(() => {}));
  });
}

export async function reject(draftId: string) {
  return attempt((s) => team().assistant.reject(s, draftId));
}

export async function saveSettings(data: FormData) {
  const on = (key: string) => data.get(key) === "on";
  const result = await attempt((s) =>
    team().assistant.save(s, {
      enabled: on("enabled"),
      provider: text(data, "provider") as Provider,
      baseUrl: text(data, "baseUrl"),
      model: text(data, "model"),
      key: text(data, "key"),
      excludeMail: on("excludeMail"),
      excludePrivate: on("excludePrivate"),
      excludeResponses: on("excludeResponses"),
    }),
  );
  if (result.error) return result;
  redirect("/assistant/settings?saved=1");
}
