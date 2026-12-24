"use server";

import type { Session } from "@platform/auth";
import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

export async function post(channelId: string, parentId: string | undefined, data: FormData) {
  return attempt((s) => team().chat.post(s, channelId, text(data, "body"), parentId));
}
export async function editMessage(id: string, data: FormData) {
  return attempt((s) => team().chat.edit(s, id, text(data, "body")));
}
export async function removeMessage(id: string) {
  return attempt((s) => team().chat.remove(s, id));
}
export async function react(id: string, emoji: string) {
  return attempt((s) => team().chat.react(s, id, emoji));
}
export async function createChannel(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().chat.createChannel(s, { name: text(data, "name"), topic: text(data, "topic"), isPrivate: data.get("private") === "on", memberIds: data.getAll("member").map(String) })).id;
  });
  if (result.error) return result;
  redirect(`/chat/${id}`);
}
export async function addMembers(channelId: string, data: FormData) {
  return attempt((s) => team().chat.addMembers(s, channelId, data.getAll("member").map(String)));
}
export async function leave(channelId: string) {
  const result = await attempt((s) => team().chat.leave(s, channelId));
  if (result.error) return result;
  redirect("/chat");
}
/** Read up to the newest message on screen, and clear what the inbox says about these. */
export async function readChannel(channelId: string, upTo: string | undefined, seen: string[]) {
  const s = await requireSession();
  const moved = upTo ? await team().chat.markRead(s, channelId, upTo) : false;
  await team().inbox.markSeen(s, [{ kind: "channel", id: channelId }, ...seen.slice(0, 200).map((id) => ({ kind: "message", id }))]);
  return moved;
}

export type GuestLink = { path: string } | { error: string };
const guestLink = async (make: (s: Session) => Promise<string>): Promise<GuestLink> => {
  let token = "";
  const { error } = await attempt(async (s) => void (token = await make(s)));
  return error ? { error } : { path: `/guest/join/${token}` };
};
export async function inviteGuest(channelId: string, data: FormData): Promise<GuestLink> {
  return guestLink((s) => team().guests.invite(s, channelId, { name: text(data, "name"), days: Number(text(data, "days")), seesAll: data.get("all") === "on" }));
}
export async function newGuestLink(id: string): Promise<GuestLink> {
  return guestLink((s) => team().guests.renew(s, id));
}
export async function removeGuest(id: string) {
  return attempt((s) => team().guests.remove(s, id));
}
