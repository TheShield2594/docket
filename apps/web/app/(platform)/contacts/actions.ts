"use server";

import { redirect } from "next/navigation";
import { attempt } from "@/lib/actions";
import { team } from "@/lib/platform";
import { all, maybe, ownFrom, text } from "./read-form";

const fields = (data: FormData) => ({
  name: maybe(data, "name"),
  emails: all(data, "email"),
  phones: all(data, "phone"),
  website: maybe(data, "website"),
  social: all(data, "social"),
  company: maybe(data, "company"),
  role: maybe(data, "role"),
  stage: maybe(data, "stage"),
  ownerId: maybe(data, "owner"),
  about: maybe(data, "about"),
  ...ownFrom(data),
});

export async function createContact(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().contacts.create(s, { ...fields(data), name: text(data, "name") })).id;
  });
  if (result.error) return result;
  redirect(`/contacts/${id}`);
}
export async function addSender(name: string, email: string) {
  return attempt((s) => team().contacts.create(s, { name: name || email, email }));
}
export async function updateContact(id: string, data: FormData) {
  return attempt((s) => team().contacts.update(s, id, fields(data)));
}
export async function commentOnContact(id: string, data: FormData) {
  return attempt((s) => team().contacts.comment(s, id, text(data, "body"), text(data, "parent") || undefined));
}
/** Makes the second into part of the first. */
export async function mergeContacts(keepId: string, otherId: string) {
  const result = await attempt((s) => team().contacts.merge(s, keepId, otherId));
  if (result.error) return result;
  redirect(`/contacts/${keepId}`);
}
export async function deleteContact(id: string) {
  const result = await attempt((s) => team().contacts.remove(s, id));
  if (result.error) return result;
  redirect("/contacts");
}
