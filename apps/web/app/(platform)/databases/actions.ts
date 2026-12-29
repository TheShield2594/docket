"use server";

import type { CellValue, ViewConfig } from "@platform/team/table";
import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { team } from "@/lib/platform";

const totalFrom = (data: FormData) => (data.has("via") ? { via: text(data, "via"), of: text(data, "of"), how: text(data, "how") } : undefined);
const lookupFrom = (data: FormData) => (data.has("lookupVia") ? { via: text(data, "lookupVia"), of: text(data, "lookupOf") } : undefined);
const lines = (s: string) => s.split(/\r?\n/);

export async function createDatabase(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().databases.create(s, text(data, "name"), data.has("private"))).id;
  });
  if (result.error) return result;
  redirect(`/databases/${id}`);
}
export async function renameDatabase(id: string, data: FormData) {
  return attempt((s) => team().databases.rename(s, id, text(data, "name")));
}
export async function setPrivate(id: string, isPrivate: boolean) {
  return attempt((s) => team().databases.setPrivate(s, id, isPrivate));
}
export async function deleteDatabase(id: string) {
  const result = await attempt((s) => team().databases.remove(s, id));
  if (result.error) return result;
  redirect("/databases");
}

export async function addField(id: string, data: FormData) {
  return attempt((s) => team().databases.addField(s, id, { name: text(data, "name"), type: text(data, "type"), options: lines(text(data, "options")), database: text(data, "database"), pairName: text(data, "pairName"), formula: text(data, "formula"), total: totalFrom(data), lookup: lookupFrom(data), description: text(data, "description"), format: text(data, "format") }));
}
export async function updateField(id: string, fieldId: string, data: FormData) {
  const options = data.getAll("option").map((name, i) => ({ id: String(data.getAll("optionId")[i]), name: String(name) }));
  return attempt((s) => team().databases.updateField(s, id, fieldId, { name: text(data, "name"), formula: maybe(data, "formula"), total: totalFrom(data), lookup: lookupFrom(data), description: maybe(data, "description"), format: maybe(data, "format"), ...(options.length || data.has("add") ? { options, add: lines(text(data, "add")) } : {}) }));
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
  return attempt((s) => team().databases.addRow(s, id, { name: text(data, "name"), templateId: text(data, "template") || undefined }));
}
/** Copies rows. */
export async function duplicateRows(id: string, rowIds: string[]) {
  return attempt((s) => team().databases.duplicate(s, id, rowIds));
}
/** Copies one row, and opens the copy. */
export async function duplicateRow(id: string, rowId: string) {
  let to = "";
  const result = await attempt(async (s) => {
    to = (await team().databases.duplicate(s, id, [rowId]))[0]!.id;
  });
  if (result.error) return result;
  redirect(`/databases/${id}/${to}`);
}
export async function pasteCells(id: string, input: { rowIds: string[]; fieldIds: string[]; cells: string[][] }): Promise<{ error?: string; done?: { changed: number; added: number; skipped: string[] } }> {
  let done: { changed: number; added: number; skipped: string[] } | undefined;
  const { error } = await attempt(async (s) => {
    done = await team().databases.paste(s, id, input);
  });
  return error ? { error } : { done: done! };
}
/** Puts what one row has in a field in others too. Returns how many changed. */
export async function fillRows(id: string, fieldId: string, from: string, rowIds: string[]): Promise<{ error?: string; changed?: number }> {
  let changed = 0;
  const { error } = await attempt(async (s) => {
    changed = await team().databases.fill(s, id, fieldId, from, rowIds);
  });
  return error ? { error } : { changed };
}
export async function saveTemplate(id: string, rowId: string, data: FormData) {
  return attempt((s) => team().databases.saveTemplate(s, id, rowId, { name: text(data, "name"), templateId: text(data, "template") || undefined }));
}
export async function deleteTemplate(id: string, templateId: string) {
  return attempt((s) => team().databases.removeTemplate(s, id, templateId));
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
  return attempt((s) => team().databases.comment(s, id, rowId, text(data, "body"), text(data, "parent") || undefined));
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
export async function renameView(id: string, viewId: string, data: FormData) {
  return attempt((s) => team().databases.renameView(s, id, viewId, text(data, "name")));
}
export async function moveView(id: string, viewId: string, by: -1 | 1) {
  return attempt((s) => team().databases.moveView(s, id, viewId, by === 1 ? 1 : -1));
}
export async function deleteView(id: string, viewId: string) {
  const result = await attempt((s) => team().databases.removeView(s, id, viewId));
  if (result.error) return result;
  redirect(`/databases/${id}`);
}
