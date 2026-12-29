"use server";

import type { Pointer } from "@platform/team/server";
import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { team } from "@/lib/platform";
import { ownFrom } from "../read-form";

const fields = (data: FormData) => ({ name: maybe(data, "name"), domain: maybe(data, "domain"), stage: maybe(data, "stage"), ownerId: maybe(data, "owner"), about: maybe(data, "about"), ...ownFrom(data) });

export async function createCompany(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().companies.create(s, { ...fields(data), name: text(data, "name") })).id;
  });
  if (result.error) return result;
  redirect(`/contacts/companies/${id}`);
}
export async function createCompanyAt(name: string, domain: string) {
  return attempt((s) => team().companies.create(s, { name, domain }));
}
export async function updateCompany(id: string, data: FormData) {
  return attempt((s) => team().companies.update(s, id, fields(data)));
}
export async function commentOnCompany(id: string, data: FormData) {
  return attempt((s) => team().companies.comment(s, id, text(data, "body"), text(data, "parent") || undefined));
}
export async function deleteCompany(id: string) {
  const result = await attempt((s) => team().companies.remove(s, id));
  if (result.error) return result;
  redirect("/contacts/companies");
}

/** Adds a row that points at a contact or company. */
export async function addRecord(about: Pointer, data: FormData) {
  return attempt((s) => team().databases.addRow(s, text(data, "database"), { name: text(data, "name"), about }));
}
export async function startDeals() {
  return attempt((s) => team().databases.createPipeline(s));
}
