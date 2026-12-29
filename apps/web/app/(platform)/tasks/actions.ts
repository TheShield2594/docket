"use server";

import { taskHref, type TaskGroup, type TaskView } from "@platform/team/tasks";
import type { Session } from "@platform/auth";
import { snoozeUntil } from "@platform/team/snooze";
import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { dayOf, fromLocal } from "@/lib/dates";
import { team } from "@/lib/platform";
import { readQuickTask } from "@/lib/quick-task";
import { timeZone } from "@/lib/time";

const fields = (data: FormData) => ({
  title: maybe(data, "title"),
  body: maybe(data, "body"),
  status: maybe(data, "status"),
  priority: data.has("priority") ? Number(text(data, "priority")) : undefined,
  assigneeId: maybe(data, "assignee"),
  projectId: maybe(data, "project"),
  parentId: maybe(data, "parent"),
  sectionId: maybe(data, "section"),
  dueOn: maybe(data, "due"),
  dueTime: maybe(data, "time"),
  repeatRule: maybe(data, "repeat"),
});

/** Reads natural-language dates, priorities, projects and repeats from the title box. */
async function parsed(data: FormData, s: Session) {
  const base = fields(data);
  const raw = text(data, "title");
  const quick = await readQuickTask(s, raw);
  return {
    ...base,
    title: quick.title,
    // An explicit form choice wins; title tokens only fill untouched defaults.
    dueOn: base.dueOn || quick.dueOn,
    priority: base.priority ? base.priority : quick.priority,
    projectId: base.projectId || quick.projectId,
    repeatRule: base.repeatRule || quick.repeatRule,
  };
}

/** The “Only me” box, on forms that have one. */
const onlyMe = (data: FormData) => data.get("private") === "on";

/** `kind:id`, from a page that offers "make a task". */
function source(value: string) {
  const [kind, id] = value.split(":");
  return kind && id ? { kind, id } : undefined;
}

export async function addTask(data: FormData) {
  return attempt(async (s) => team().tasks.create(s, { ...(await parsed(data, s)), tz: await timeZone(), isPrivate: onlyMe(data) }));
}

export async function createTask(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().tasks.create(s, { ...(await parsed(data, s)), tz: await timeZone(), reminders: data.getAll("reminder").filter(Boolean).map(Number), from: source(text(data, "from")), isPrivate: onlyMe(data), uploads: data.getAll("uploaded").map(String) })).id;
  });
  if (result.error) return result;
  redirect(`/tasks/${id}`);
}

export async function addSubtask(parentId: string, data: FormData) {
  return attempt((s) => team().tasks.create(s, { title: text(data, "title"), parentId }));
}

export async function updateTask(id: string, data: FormData) {
  return attempt(async (s) => team().tasks.update(s, id, { ...fields(data), tz: await timeZone() }, { today: dayOf(new Date(), await timeZone()) }));
}
export async function moveTask(id: string, status: string) {
  return attempt(async (s) => team().tasks.update(s, id, { status }, { today: dayOf(new Date(), await timeZone()) }));
}
/** Moves a card on a board to another column, whatever the columns go by. */
export async function moveToGroup(id: string, group: TaskGroup, to: string) {
  return attempt(async (s) => team().tasks.update(s, id, groupPatch(group, to), { today: dayOf(new Date(), await timeZone()) }));
}
const groupPatch = (group: TaskGroup, to: string) =>
  group === "project" ? { projectId: to || null } : group === "assignee" ? { assigneeId: to || null } : group === "priority" ? { priority: Number(to) } : group === "section" ? { sectionId: to || null } : { status: to };
/** Puts a task before another in the order people made, or last. `to` is the heading it's under now. */
export async function placeTask(id: string, beforeId: string | null, group: TaskGroup, to?: string) {
  return attempt(async (s) => team().tasks.place(s, id, beforeId, to === undefined || group === "none" ? undefined : groupPatch(group, to), { today: dayOf(new Date(), await timeZone()) }));
}

export async function addReminder(id: string, data: FormData) {
  return attempt(async (s) => team().tasks.addReminder(s, id, Number(text(data, "before") || NaN), await timeZone()));
}
export async function removeReminder(id: string, reminderId: string) {
  return attempt((s) => team().tasks.removeReminder(s, id, reminderId));
}
/** One of the usual times to put something off until, or one of the person's own. */
export async function remindLater(id: string, data: FormData) {
  const tz = await timeZone();
  const at = snoozeUntil(text(data, "until"), tz) ?? fromLocal(text(data, "at"), tz);
  return attempt((s) => team().tasks.remindLater(s, id, at));
}
export async function dontRemind(id: string) {
  return attempt((s) => team().tasks.remindLater(s, id, null));
}
export async function addLabel(id: string, data: FormData) {
  return attempt((s) => team().tasks.addLabel(s, id, text(data, "name")));
}
export async function takeLabel(id: string, labelId: string) {
  return attempt((s) => team().tasks.takeLabel(s, id, labelId));
}
export async function renameLabel(id: string, data: FormData) {
  return attempt((s) => team().tasks.renameLabel(s, id, text(data, "name")));
}
export async function removeLabel(id: string) {
  return attempt((s) => team().tasks.removeLabel(s, id));
}
export async function addSection(projectId: string, data: FormData) {
  return attempt((s) => team().tasks.addSection(s, projectId, text(data, "name")));
}
export async function renameSection(id: string, data: FormData) {
  return attempt((s) => team().tasks.renameSection(s, id, text(data, "name")));
}
export async function moveSection(id: string, by: -1 | 1) {
  return attempt((s) => team().tasks.moveSection(s, id, by));
}
export async function removeSection(id: string) {
  return attempt((s) => team().tasks.removeSection(s, id));
}
export async function startFocus(id: string, data: FormData) {
  return attempt((s) => team().tasks.startFocus(s, id, Number(text(data, "minutes"))));
}
export async function stopFocus(focusId: string) {
  return attempt((s) => team().tasks.stopFocus(s, focusId));
}
/** Makes a task from something in one go. It's private if not everyone can see that. */
export async function makeTaskFrom(from: string) {
  return attempt((s) => team().tasks.createFrom(s, source(from) ?? { kind: "", id: "" }));
}
/** `inside` opens its subtasks too. Making it private always takes them along. */
export async function setTaskPrivate(id: string, isPrivate: boolean, inside?: boolean) {
  return attempt((s) => team().tasks.setPrivate(s, id, isPrivate, inside));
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
  return attempt((s) => team().tasks.comment(s, id, text(data, "body"), text(data, "parent") || undefined));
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
