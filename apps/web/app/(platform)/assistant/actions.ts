"use server";

import type { Provider } from "@platform/llm/model";
import { CHATGPT_MINUTES } from "@platform/team/server";
import { cookies } from "next/headers";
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
    if (made.kind === "mail" || made.kind === "event") after(() => Promise.all([team().mail.deliver(), team().calendars.sync(s, false)]).then(() => {}));
  });
}

export async function reject(draftId: string) {
  return attempt((s) => team().assistant.reject(s, draftId));
}

/** Holds a half-finished ChatGPT sign-in, sealed, until the person pastes the address they ended up at. */
const CONNECT_COOKIE = { name: "chatgpt_sign_in", path: "/assistant" };

/** Gives back the page to sign in at. It's opened in another tab, as the person has to come back here by themselves. */
export async function startConnect(another: boolean): Promise<{ error?: string; url?: string }> {
  let url = "";
  const result = await attempt(async (s) => {
    const started = await team().assistant.startConnect(s, another);
    (await cookies()).set({ ...CONNECT_COOKIE, value: started.ticket, httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: CHATGPT_MINUTES * 60 });
    url = started.url;
  });
  return result.error ? result : { url };
}

export async function finishConnect(data: FormData) {
  return attempt(async (s) => {
    const jar = await cookies();
    await team().assistant.finishConnect(s, jar.get(CONNECT_COOKIE.name)?.value, text(data, "address"));
    jar.delete(CONNECT_COOKIE);
  });
}

export async function disconnect() {
  let told = true;
  const result = await attempt(async (s) => {
    told = await team().assistant.disconnect(s);
  });
  if (result.error || told) return result;
  redirect("/assistant?untold=1");
}

export async function saveOwn(data: FormData) {
  const result = await attempt((s) => team().assistant.saveOwn(s, { provider: text(data, "provider") as Provider, model: text(data, "model"), key: text(data, "key") }));
  if (result.error) return result;
  redirect("/assistant");
}

export async function forgetOwn() {
  return attempt((s) => team().assistant.saveOwn(s, { provider: null, model: "" }));
}

export async function saveSettings(data: FormData) {
  const on = (key: string) => data.get(key) === "on";
  const result = await attempt((s) =>
    team().assistant.save(s, {
      enabled: on("enabled"),
      provider: data.get("who") === "each" ? null : (text(data, "provider") as Provider),
      baseUrl: text(data, "baseUrl"),
      model: text(data, "model"),
      key: text(data, "key"),
      people: data.getAll("people") as Provider[],
      excludeMail: on("excludeMail"),
      excludePrivate: on("excludePrivate"),
      excludeResponses: on("excludeResponses"),
    }),
  );
  if (result.error) return result;
  redirect("/assistant/settings?saved=1");
}
