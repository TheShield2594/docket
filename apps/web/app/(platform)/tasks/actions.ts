"use server";

import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { team } from "@/lib/platform";

const fields = (data: FormData) => ({
  title: maybe(data, "title"),
  body: maybe(data, "body"),
  status: maybe(data, "status"),
  priority: data.has("priority") ? Number(text(data, "priority")) : undefined,
  assigneeId: maybe(data, "assignee"),
  projectId: maybe(data, "project"),
  dueOn: maybe(data, "due"),
});

/** `kind:id`, from a page that offers "make a task". */
function source(value: string) {
  const [kind, id] = value.split(":");
  return kind && id ? { kind, id } : undefined;
}

export async function addTask(data: FormData) {
  return attempt((s) => team().tasks.create(s, { ...fields(data), title: text(data, "title") }));
}

export async function createTask(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().tasks.create(s, { ...fields(data), title: text(data, "title"), from: source(text(data, "from")) })).id;
  });
  if (result.error) return result;
  redirect(`/tasks/${id}`);
}

export async function updateTask(id: string, data: FormData) {
  return attempt((s) => team().tasks.update(s, id, fields(data)));
}
export async function moveTask(id: string, status: string) {
  return attempt((s) => team().tasks.update(s, id, { status }));
}
export async function commentOnTask(id: string, data: FormData) {
  return attempt((s) => team().tasks.comment(s, id, text(data, "body")));
}
export async function deleteTask(id: string) {
  const result = await attempt((s) => team().tasks.remove(s, id));
  if (result.error) return result;
  redirect("/tasks");
}
export async function addProject(data: FormData) {
  return attempt((s) => team().tasks.createProject(s, text(data, "name")));
}
export async function archiveProject(id: string) {
  const result = await attempt((s) => team().tasks.archiveProject(s, id));
  if (result.error) return result;
  redirect("/tasks");
}
