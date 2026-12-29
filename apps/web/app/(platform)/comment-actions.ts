"use server";

import { attempt, text } from "@/lib/actions";
import { team } from "@/lib/platform";

export async function editComment(id: string, data: FormData) {
  return attempt((s) => team().comments.edit(s, id, text(data, "body")));
}
export async function removeComment(id: string) {
  return attempt((s) => team().comments.remove(s, id));
}
export async function resolveDiscussion(id: string, on: boolean) {
  return attempt((s) => team().comments.resolve(s, id, on));
}
