"use server";

import type { Pointer } from "@platform/team/server";
import { attempt } from "@/lib/actions";
import { requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

export async function setDone(ids: string[], done: boolean) {
  return attempt((s) => team().inbox.setDone(s, ids, done));
}

/** Opening something reads its notifications. Changes reach the page as a live event. */
export async function markSeen(about: Pointer[]) {
  await team().inbox.markSeen(await requireSession(), about);
}
