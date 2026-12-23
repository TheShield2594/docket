"use server";

import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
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
