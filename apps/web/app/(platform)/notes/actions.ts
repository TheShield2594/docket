"use server";

import { mentionToken } from "@platform/team/text";
import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { team } from "@/lib/platform";

export async function createNote(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().notes.create(s, { title: text(data, "title"), isPrivate: data.get("private") === "on" })).id;
  });
  if (result.error) return result;
  redirect(`/notes/${id}`);
}
export async function renameNote(id: string, data: FormData) {
  return attempt((s) => team().notes.rename(s, id, text(data, "title")));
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
/** Turns a line of a note into a task, and gives back the text that links to it. */
export async function taskFromLine(noteId: string, title: string, done = false): Promise<{ error?: string; token?: string }> {
  let token = "";
  const result = await attempt(async (s) => {
    const task = await team().tasks.create(s, { title: title.slice(0, 200), status: done ? "done" : "todo", from: { kind: "note", id: noteId } });
    token = mentionToken({ label: task.title, kind: "task", id: task.id });
  });
  return result.error ? result : { token };
}
