"use server";

import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { team } from "@/lib/platform";

const fields = (data: FormData) => ({
  name: maybe(data, "name"),
  email: maybe(data, "email"),
  phone: maybe(data, "phone"),
  company: maybe(data, "company"),
  role: maybe(data, "role"),
  stage: maybe(data, "stage"),
  ownerId: maybe(data, "owner"),
  about: maybe(data, "about"),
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
export async function deleteContact(id: string) {
  const result = await attempt((s) => team().contacts.remove(s, id));
  if (result.error) return result;
  redirect("/contacts");
}
