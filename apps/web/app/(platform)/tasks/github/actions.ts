"use server";

import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { team } from "@/lib/platform";

export async function saveGitHub(data: FormData) {
  const result = await attempt((s) => team().github.saveSettings(s, { enabled: data.get("enabled") === "on", token: text(data, "token"), forgetToken: data.get("forget") === "on", completeOnMerge: data.get("complete") === "on" }));
  if (result.error) return result;
  redirect("/tasks/github?saved=1");
}
export async function attachPull(taskId: string, data: FormData) {
  return attempt((s) => team().github.attach(s, taskId, text(data, "address")));
}
export async function detachPull(taskId: string, id: string) {
  return attempt((s) => team().github.detach(s, taskId, id));
}
