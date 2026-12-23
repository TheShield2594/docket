"use server";

import { redirect } from "next/navigation";
import { attempt, text } from "@/lib/actions";
import { team } from "@/lib/platform";

export async function createCanvas(data: FormData) {
  let id = "";
  const result = await attempt(async (s) => {
    id = (await team().canvases.create(s, { title: text(data, "title"), isPrivate: data.get("private") === "on" })).id;
  });
  if (result.error) return result;
  redirect(`/canvas/${id}`);
}
export async function renameCanvas(id: string, data: FormData) {
  return attempt((s) => team().canvases.rename(s, id, text(data, "title")));
}
export async function setPrivate(id: string, isPrivate: boolean) {
  return attempt((s) => team().canvases.setPrivate(s, id, isPrivate));
}
export async function deleteCanvas(id: string) {
  const result = await attempt((s) => team().canvases.remove(s, id));
  if (result.error) return result;
  redirect("/canvas");
}
