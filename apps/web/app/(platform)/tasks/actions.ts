"use server";

import { taskHref, type TaskGroup, type TaskView } from "@platform/team/tasks";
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
/** Moves a card on a board to another column, whatever the columns go by. */
export async function moveToGroup(id: string, group: TaskGroup, to: string) {
  const patch = group === "project" ? { projectId: to || null } : group === "assignee" ? { assigneeId: to || null } : group === "priority" ? { priority: Number(to) } : { status: to };
  return attempt((s) => team().tasks.update(s, id, patch));
}
/** Makes a task from something in one go. `openly` once the person has been told everyone will see it. */
export async function makeTaskFrom(from: string, openly: boolean) {
  return attempt((s) => team().tasks.createFrom(s, source(from) ?? { kind: "", id: "" }, openly));
}
export async function saveTaskView(id: string | undefined, view: TaskView, data?: FormData) {
  let to = "";
  const result = await attempt(async (s) => {
    const saved = await team().tasks.saveView(s, { id, name: data && text(data, "name"), config: view });
    to = taskHref(saved.config, saved.id);
  });
  if (result.error) return result;
  redirect(to);
}
export async function removeTaskView(id: string) {
  const result = await attempt((s) => team().tasks.removeView(s, id));
  if (result.error) return result;
  redirect("/tasks");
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
