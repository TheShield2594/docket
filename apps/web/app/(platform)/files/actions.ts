"use server";

import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { requireSession } from "@/lib/guard";
import type { FileTarget, SeveralFiles } from "@platform/team/server";
import { team } from "@/lib/platform";

/** The "move to" list: a folder's ID, or the top of either space. */
const target = (data: FormData) => {
  const to = text(data, "to");
  return to === "shared" || to === "private" ? { home: to as "shared" | "private" } : { folderId: to };
};

export async function createFolder(parentId: string | undefined, isPrivate: boolean, data: FormData) {
  return attempt((s) => team().files.createFolder(s, { name: text(data, "name"), parentId, isPrivate }));
}
export async function renameFolder(id: string, data: FormData) {
  return attempt((s) => team().files.renameFolder(s, id, text(data, "name")));
}
export async function moveFolder(id: string, data: FormData) {
  return attempt((s) => team().files.moveFolder(s, id, target(data)));
}
export async function deleteFolder(id: string, back: string) {
  const result = await attempt((s) => team().files.removeFolder(s, id));
  if (result.error) return result;
  redirect(back);
}
/** Moves or deletes several at once, and says which couldn't be. `to` is as in the "move to" list. */
export async function fileSeveral(items: FileTarget[], to: string | null): Promise<{ error?: string; result?: SeveralFiles }> {
  let result: SeveralFiles | undefined;
  const { error } = await attempt(async (s) => {
    result = await team().files.several(s, items, to === null ? "remove" : { to: to === "shared" || to === "private" ? { home: to } : { folderId: to } });
  });
  return error ? { error } : { result: result! };
}
/** Whether several can be downloaded together, and which can't. */
export async function checkDownload(items: FileTarget[]): Promise<{ error?: string; files?: number; failed?: SeveralFiles["failed"] }> {
  let out: { files: number; failed: SeveralFiles["failed"] } | undefined;
  const { error } = await attempt(async (s) => {
    const { entries, failed } = await team().files.gather(s, items);
    out = { files: entries.length, failed };
  });
  return error ? { error } : out!;
}
/** Opening a file reads its notifications, and puts it among this person's recent ones. */
export async function openedFile(id: string) {
  const session = await requireSession();
  await Promise.all([team().files.open(session, id), team().inbox.markSeen(session, [{ kind: "file", id }])]);
}
export async function renameFile(id: string, data: FormData) {
  return attempt((s) => team().files.rename(s, id, text(data, "name")));
}
export async function moveFile(id: string, data: FormData) {
  return attempt((s) => team().files.move(s, id, target(data)));
}
export async function restoreFile(id: string, version: number) {
  return attempt((s) => team().files.restore(s, id, version));
}
export async function deleteFile(id: string) {
  const result = await attempt((s) => team().files.remove(s, id));
  if (result.error) return result;
  redirect("/files");
}
export async function saveAttachment(attachmentId: string) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().files.saveAttachment(s, attachmentId)).id;
  });
  if (result.error) return result;
  redirect(`/files/${id}`);
}
