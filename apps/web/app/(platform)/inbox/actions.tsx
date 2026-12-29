"use server";

import type { Session } from "@platform/auth";
import { TeamError, type InboxState, type MailState, type Pointer } from "@platform/team/server";
import { INBOX_SOURCES, NOTIFICATION_TYPES, readTime, type NoticeKind } from "@platform/team/notices";
import { after } from "next/server";
import type { ReactNode } from "react";
import { attempt, text } from "@/lib/actions";
import { dayOf } from "@/lib/dates";
import { requireSession } from "@/lib/guard";
import { customInboxSnoozeUntil, inboxSnoozeUntil, type InboxSnoozePreset } from "@/lib/inbox-triage";
import { readStates } from "@/lib/mail-undo";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Preview } from "./preview";

/** How things were before a change. `task` and `thread` are for changes to the thing itself. */
export interface InboxUndo {
  items: InboxState[];
  task?: { id: string; status: string } | undefined;
  thread?: MailState | undefined;
}
export interface Changed {
  error?: string;
  undo?: InboxUndo;
}

async function change(run: (s: Session) => Promise<InboxUndo | undefined>): Promise<Changed> {
  let undo: InboxUndo | undefined;
  const result = await attempt(async (s) => void (undo = await run(s)));
  return result.error ? result : undo ? { undo } : {};
}
const items = async (states: Promise<InboxState[]>): Promise<InboxUndo> => ({ items: await states });

export async function setDone(ids: string[], done: boolean) {
  return change((s) => items(team().inbox.setDone(s, ids, done)));
}

export async function setRead(ids: string[], read: boolean) {
  return change((s) => items(team().inbox.setRead(s, ids, read)));
}

export async function snoozeInbox(ids: string[], preset: InboxSnoozePreset): Promise<Changed> {
  const until = inboxSnoozeUntil(preset, await timeZone());
  if (!until) return { error: "Choose when to snooze until." };
  return change((s) => items(team().inbox.snooze(s, ids, until)));
}

export async function snoozeInboxCustom(ids: string[], at: string): Promise<Changed> {
  const until = customInboxSnoozeUntil(at, await timeZone());
  if (!until) return { error: "Choose when to snooze until." };
  return change((s) => items(team().inbox.snooze(s, ids, until)));
}

export async function unsnoozeInbox(ids: string[]) {
  return change((s) => items(team().inbox.unsnooze(s, ids)));
}

/** Finishes the task, or archives the mail, that a notification is about. The notification is then dealt with too. */
export async function actOnInbox(id: string, act: "complete" | "archive"): Promise<Changed> {
  const today = dayOf(new Date(), await timeZone());
  const result = await change(async (s) => {
    const n = await team().inbox.get(s, id);
    if (!n || n.kind !== (act === "complete" ? "task" : "thread")) throw new TeamError("not_found", "That doesn't exist any more, or you can't see it.");
    if (act === "archive") {
      const [was] = await team().mail.statesOf(s, [n.entityId]);
      await team().mail.setArchived(s, n.entityId, true);
      return { ...(await items(team().inbox.setDone(s, [id], true))), thread: was };
    }
    const { task } = await team().tasks.get(s, n.entityId);
    await team().tasks.update(s, task.id, { status: "done" }, { today });
    const undo = await items(team().inbox.setDone(s, [id], true));
    // Finishing a repeating task has already added the next one, so there's no simple way back.
    return task.repeatRule ? undefined : { ...undo, task: { id: task.id, status: task.status } };
  });
  if (act === "archive" && !result.error) after(() => team().mail.pushChanges().then(() => {}));
  return result;
}

export async function undoInbox(undo: InboxUndo) {
  const result = await attempt(async (s) => {
    if (undo.task) await team().tasks.update(s, undo.task.id, { status: undo.task.status });
    if (undo.thread) await team().mail.putBack(s, readStates([undo.thread]));
    await team().inbox.restore(s, undo.items);
  });
  if (undo.thread && !result.error) after(() => team().mail.pushChanges().then(() => {}));
  return result;
}

/** What a notification is about, drawn as this person may see it. Looking doesn't mark it read. */
export async function previewInbox(id: string): Promise<ReactNode> {
  const session = await requireSession();
  const n = await team().inbox.get(session, id);
  return n ? <Preview session={session} n={n} tz={await timeZone()} /> : <p className="note">This is gone, or you can&apos;t see it any more.</p>;
}

/** For each type: in the inbox, at the top of it, or kept out. Sources that aren't ticked are kept out. */
export async function saveInboxRules(data: FormData) {
  const types = (value: string) => NOTIFICATION_TYPES.filter((t) => text(data, `type:${t}`) === value);
  const on = data.getAll("source").map(String);
  return attempt((s) => team().inbox.saveRules(s, { offTypes: types("off"), pinned: types("top"), offSources: Object.keys(INBOX_SOURCES).filter((x) => !on.includes(x)) }));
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
      dueHour: text(data, "due") === "" ? null : Number(text(data, "due")),
      tz,
    }),
  );
}
export async function tryDevice(id: string) {
  return attempt((s) => team().notices.tryDevice(s, id));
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
