"use server";

import type { Session } from "@platform/auth";
import { redirect } from "next/navigation";
import { resolveSchedule } from "@platform/team/mail-schedule";
import { attempt, maybe, text } from "@/lib/actions";
import { requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

/** Sends a message, or puts it aside for later when the form says so. A time that's been filled in always counts. */
export async function post(channelId: string, parentId: string | undefined, data: FormData) {
  const { sendAt, error } = resolveSchedule({ preset: maybe(data, "preset"), at: maybe(data, "at") }, await timeZone());
  if (error) return { error };
  if (sendAt) return attempt((s) => team().chat.schedule(s, channelId, text(data, "body"), sendAt, parentId));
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

/** Unread again from this message on. */
export async function markUnread(id: string) {
  return attempt((s) => team().chat.markUnread(s, id));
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

export async function pinMessage(id: string, on: boolean) {
  return attempt((s) => team().chat.pin(s, id, on));
}
export async function saveMessage(id: string, on: boolean) {
  return attempt((s) => team().chat.save(s, id, on));
}
export async function followThread(id: string, on: boolean) {
  return attempt((s) => team().chat.follow(s, id, on));
}
export async function remindOfMessage(id: string, data: FormData) {
  const { sendAt, error } = resolveSchedule({ preset: maybe(data, "preset"), at: maybe(data, "at") }, await timeZone());
  if (error || !sendAt) return { error: error?.startsWith("Choose a time") ? error : "Choose when to be reminded." };
  return attempt((s) => team().chat.remind(s, id, sendAt));
}
export async function dropReminder(id: string) {
  return attempt((s) => team().chat.remind(s, id, null));
}
export async function changeScheduled(id: string, data: FormData) {
  const { sendAt, error } = resolveSchedule({ at: text(data, "at") }, await timeZone());
  if (error || !sendAt) return { error: error ?? "Choose a date and time to send it." };
  return attempt((s) => team().chat.reschedule(s, id, { body: text(data, "body"), sendAt }));
}
export async function cancelScheduled(id: string) {
  return attempt((s) => team().chat.cancelScheduled(s, id));
}
export async function sendScheduledNow(id: string) {
  return attempt((s) => team().chat.sendScheduledNow(s, id));
}
/** `to` is a channel, or `with:` someone. Says where it is now. */
export async function forwardMessage(id: string, data: FormData): Promise<{ error: string } | { href: string }> {
  const to = text(data, "to");
  if (!to) return { error: "Choose where to send it." };
  let href = "";
  const { error } = await attempt(async (s) => {
    const channelId = to.startsWith("with:") ? (await team().chat.openDm(s, [to.slice(5)])).id : to;
    const m = await team().chat.forward(s, id, { channelId, note: text(data, "note"), confirmed: data.get("confirmed") === "on" });
    href = `/chat/${m.channelId}?at=${m.id}`;
  });
  return error ? { error } : { href };
}
export async function updateChannel(id: string, data: FormData) {
  return attempt((s) => team().chat.updateChannel(s, id, { name: text(data, "name"), topic: text(data, "topic") }));
}
export async function archiveChannel(id: string, on: boolean) {
  return attempt((s) => team().chat.archive(s, id, on));
}
export async function setPreviews(id: string, on: boolean) {
  return attempt((s) => team().chat.setPreviews(s, id, on));
}
