"use server";

import { attempt } from "@/lib/actions";
import { team } from "@/lib/platform";

export async function putBack(kind: string, id: string) {
  return attempt((s) => team().trash.putBack(s, kind, id));
}
export async function erase(kind: string, id: string) {
  return attempt((s) => team().trash.erase(s, kind, id));
}
