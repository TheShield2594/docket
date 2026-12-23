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
export async function stopSharing(about: Pointer, channelId: string) {
  return attempt((s) => team().shares.unshare(s, about, channelId));
}
