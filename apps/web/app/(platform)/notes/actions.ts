"use server";

import { mentionToken } from "@platform/team/text";
import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

export async function createNote(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    // Inside another note there's no box to tick: it's as private as that one.
    const parentId = text(data, "parent") || undefined;
    id = (await team().notes.create(s, { title: text(data, "title"), isPrivate: parentId ? undefined : data.get("private") === "on", parentId, templateId: text(data, "template") || undefined })).id;
  });
  if (result.error) return result;
  redirect(`/notes/${id}`);
}
export async function renameNote(id: string, data: FormData) {
  return attempt((s) => team().notes.rename(s, id, text(data, "title")));
}
/** Where a note could be moved to. */
export async function placesFor(id: string): Promise<{ id: string; label: string }[]> {
  return team().notes.places(await requireSession(), id);
}
export async function moveNote(id: string, data: FormData) {
  return attempt((s) => team().notes.move(s, id, text(data, "parent") || null));
}
export async function setTemplate(id: string, isTemplate: boolean) {
  return attempt((s) => team().notes.setTemplate(s, id, isTemplate));
}
export async function commentOnNote(id: string, data: FormData) {
  return attempt((s) => team().notes.comment(s, id, text(data, "body")));
}
export async function setPrivate(id: string, isPrivate: boolean) {
  return attempt((s) => team().notes.setPrivate(s, id, isPrivate));
}
export async function deleteNote(id: string) {
  const result = await attempt((s) => team().notes.remove(s, id));
  if (result.error) return result;
  redirect("/notes");
}
export async function restoreVersion(id: string, versionId: string) {
  const result = await attempt((s) => team().notes.restore(s, id, versionId));
  if (result.error) return result;
  redirect(`/notes/${id}`);
}
/** Starts a new note from this one, or from an earlier version of it. */
export async function duplicateNote(id: string, versionId?: string) {
  let copy = "";
  const result = await attempt(async (s) => {
    copy = (await team().notes.duplicate(s, id, versionId)).id;
  });
  if (result.error) return result;
  redirect(`/notes/${copy}`);
}
/** Turns a line of a note into a task, and gives back the text that links to it. */
export async function taskFromLine(from: { kind: "note" | "row"; id: string }, title: string, done = false): Promise<{ error?: string; token?: string }> {
  let token = "";
  const result = await attempt(async (s) => {
    const task = await team().tasks.create(s, { title: title.slice(0, 200), status: done ? "done" : "todo", from: { kind: from.kind === "row" ? "row" : "note", id: from.id } });
    token = mentionToken({ label: task.title, kind: "task", id: task.id });
  });
  return result.error ? result : { token };
}
