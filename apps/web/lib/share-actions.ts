"use server";

import type { Pointer } from "@platform/team/server";
import { redirect } from "next/navigation";
import { attempt, text } from "./actions";
import { team } from "./platform";

export async function shareInChat(about: Pointer, data: FormData) {
  const channel = text(data, "channel");
  const result = await attempt((s) => team().shares.share(s, about, channel, text(data, "body")));
  if (result.error) return result;
  redirect(`/chat/${channel}`);
}
/** Gives something to one person, or changes what they can do with it. "none" takes it back. */
export async function giveTo(about: Pointer, data: FormData) {
  const to = text(data, "to");
  return attempt((s) => team().access.set(s, about, text(data, "person"), to === "edit" ? "edit" : to === "read" ? "read" : "none"));
}
export async function publish(noteId: string, on: boolean) {
  return attempt((s) => team().publishing.set(s, noteId, on === true));
}
export async function stopSharing(about: Pointer, channelId: string) {
  return attempt((s) => team().shares.unshare(s, about, channelId));
}
