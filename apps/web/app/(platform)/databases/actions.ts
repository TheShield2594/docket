"use server";

import type { CellValue, ViewConfig } from "@platform/team/table";
import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { team } from "@/lib/platform";

const totalFrom = (data: FormData) => (data.has("via") ? { via: text(data, "via"), of: text(data, "of"), how: text(data, "how") } : undefined);
const lines = (s: string) => s.split(/\r?\n/);

export async function createDatabase(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().databases.create(s, text(data, "name"))).id;
  });
  if (result.error) return result;
  redirect(`/databases/${id}`);
}
export async function renameDatabase(id: string, data: FormData) {
  return attempt((s) => team().databases.rename(s, id, text(data, "name")));
}
export async function setEveryone(id: string, data: FormData) {
  return attempt((s) => team().databases.setEveryone(s, id, text(data, "everyone")));
}
export async function deleteDatabase(id: string) {
  const result = await attempt((s) => team().databases.remove(s, id));
  if (result.error) return result;
  redirect("/databases");
}

export async function addField(id: string, data: FormData) {
  return attempt((s) => team().databases.addField(s, id, { name: text(data, "name"), type: text(data, "type"), options: lines(text(data, "options")), database: text(data, "database"), pairName: text(data, "pairName"), formula: text(data, "formula"), total: totalFrom(data) }));
}
export async function updateField(id: string, fieldId: string, data: FormData) {
  const options = data.getAll("option").map((name, i) => ({ id: String(data.getAll("optionId")[i]), name: String(name) }));
  return attempt((s) => team().databases.updateField(s, id, fieldId, { name: text(data, "name"), formula: maybe(data, "formula"), total: totalFrom(data), ...(options.length || data.has("add") ? { options, add: lines(text(data, "add")) } : {}) }));
}
export async function moveField(id: string, fieldId: string, by: -1 | 1) {
  return attempt((s) => team().databases.moveField(s, id, fieldId, by === 1 ? 1 : -1));
}
export async function deleteField(id: string, fieldId: string) {
  return attempt((s) => team().databases.removeField(s, id, fieldId));
}
interface Ask {
  kept: number;
  filled: number;
  keptAs: string;
  /** Sent back to agree to exactly this. */
  confirm: string;
}
/** Asks first when some values can't be kept exactly: `ask` says what would happen to them. */
export async function changeType(id: string, fieldId: string, type: string, confirmed?: string): Promise<{ error?: string; ask?: Ask }> {
  let ask: Ask | undefined;
  const result = await attempt(async (s) => {
    const r = await team().databases.changeType(s, id, fieldId, type, confirmed);
    if (!r.changed) ask = { kept: r.kept, filled: r.filled, keptAs: r.keptAs, confirm: r.confirm };
  });
  return { ...result, ...(ask ? { ask } : {}) };
}

export async function addRow(id: string, data: FormData) {
  return attempt((s) => team().databases.addRow(s, id, { name: text(data, "name"), templateId: maybe(data, "template") || undefined }));
}
/** Starts a template, and opens it to be filled in. */
export async function newTemplate(id: string, data: FormData) {
  let made = "";
  const result = await attempt(async (s) => {
    made = (await team().databases.addRow(s, id, { name: text(data, "name"), isTemplate: true })).id;
  });
  if (result.error) return result;
  redirect(`/databases/${id}/${made}`);
}
export async function copyRow(id: string, rowId: string, isTemplate: boolean) {
  let made = "";
  const result = await attempt(async (s) => {
    made = (await team().databases.copyRow(s, id, rowId, isTemplate === true)).id;
  });
  if (result.error) return result;
  redirect(`/databases/${id}/${made}`);
}
export async function restorePage(id: string, rowId: string, version: string) {
  const result = await attempt((s) => team().pages.restore(s, rowId, version));
  if (result.error) return result;
  redirect(`/databases/${id}/${rowId}`);
}
/** Adds a row on a day, from a calendar. */
export async function addRowOn(id: string, fieldId: string, day: string, data: FormData) {
  return attempt((s) => team().databases.addRow(s, id, { name: text(data, "name"), data: { [fieldId]: day } }));
}
export async function moveDays(id: string, rowId: string, o: { dateBy: string; endBy?: string | undefined; days: number; end?: boolean | undefined }) {
  return attempt((s) => team().databases.moveDays(s, id, rowId, o));
}
export async function setCell(id: string, rowId: string, fieldId: string, value: CellValue | null) {
  return attempt((s) => team().databases.setCell(s, id, rowId, fieldId, value));
}
/** Adds one file or row to a field that holds several, or takes it out. */
export async function point(id: string, rowId: string, fieldId: string, to: string, on: boolean) {
  return attempt((s) => team().databases.point(s, id, rowId, fieldId, to, on));
}
export async function commentOnRow(id: string, rowId: string, data: FormData) {
  return attempt((s) => team().databases.comment(s, id, rowId, text(data, "body")));
}
export async function deleteRow(id: string, rowId: string) {
  const result = await attempt((s) => team().databases.removeRow(s, id, rowId));
  if (result.error) return result;
  redirect(`/databases/${id}`);
}

export async function saveView(id: string, viewId: string | null, config: ViewConfig, data?: FormData) {
  let to = "";
  const result = await attempt(async (s) => {
    to = (await team().databases.saveView(s, id, { viewId: viewId ?? undefined, name: data ? text(data, "name") : undefined, config })).id;
  });
  if (result.error) return result;
  redirect(`/databases/${id}?view=${to}`);
}
export async function deleteView(id: string, viewId: string) {
  const result = await attempt((s) => team().databases.removeView(s, id, viewId));
  if (result.error) return result;
  redirect(`/databases/${id}`);
}
