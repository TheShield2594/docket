"use server";

import { messageOf, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";

export async function joinCall(id: string): Promise<{ error: string } | { url: string; token: string }> {
  const session = await requireSession();
  try {
    return await team().calls.join(session, id);
  } catch (e) {
    return { error: messageOf(e) };
  }
}
