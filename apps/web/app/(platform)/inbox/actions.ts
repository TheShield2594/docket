"use server";

import type { Pointer } from "@platform/team/server";
import { readTime, type NoticeKind } from "@platform/team/notices";
import { attempt, text } from "@/lib/actions";
import { requireSession } from "@/lib/guard";
import { customInboxSnoozeUntil, inboxSnoozeUntil, type InboxSnoozePreset } from "@/lib/inbox-triage";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

export async function setDone(ids: string[], done: boolean) {
  return attempt((s) => team().inbox.setDone(s, ids, done));
}

export async function setRead(ids: string[], read: boolean) {
  return attempt((s) => team().inbox.setRead(s, ids, read));
}

export async function snoozeInbox(ids: string[], preset: InboxSnoozePreset) {
  const tz = await timeZone();
  const until = inboxSnoozeUntil(preset, tz);
  if (!until) return { error: "Choose when to snooze until." };
  return attempt((s) => team().inbox.snooze(s, ids, until));
}

export async function snoozeInboxCustom(ids: string[], at: string) {
  const tz = await timeZone();
  const until = customInboxSnoozeUntil(at, tz);
  if (!until) return { error: "Choose when to snooze until." };
  return attempt((s) => team().inbox.snooze(s, ids, until));
}

export async function unsnoozeInbox(ids: string[]) {
  return attempt((s) => team().inbox.unsnooze(s, ids));
}

/** Opening something reads its notifications. Changes reach the page as a live event. */
export async function markSeen(about: Pointer[]) {
  await team().inbox.markSeen(await requireSession(), about);
}

export async function saveNotices(data: FormData) {
  const quiet = data.get("quiet") === "on";
  const [quietFrom, quietTo] = quiet ? [readTime(text(data, "from")), readTime(text(data, "to"))] : [null, null];
  if (quiet && (quietFrom === null || quietTo === null)) return { error: "Say when quiet hours start and end." };
  const tz = await timeZone();
  return attempt((s) =>
    team().notices.save(s, {
      kinds: data.getAll("kind") as NoticeKind[],
      details: data.get("details") === "on",
      quietFrom,
      quietTo,
      digest: data.get("digest") === "on",
      digestHour: Number(text(data, "hour")),
      tz,
    }),
  );
}
export async function removeDevice(id: string) {
  return attempt((s) => team().notices.removeDevice(s, id));
}
export async function setFavourite(about: Pointer, on: boolean) {
  return attempt((s) => team().favourites.set(s, about, on));
}
export async function setMuted(about: Pointer, on: boolean) {
  return attempt((s) => team().notices.mute(s, about, on));
}
