"use server";

import { TeamError } from "@platform/team/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { spamGuard, team } from "@/lib/platform";
import { guestSecret, keepGuest } from "./shared";

type Result = { error?: string };
const POSTS_PER_HOUR = 200;

async function trying(run: () => Promise<unknown>): Promise<Result> {
  try {
    await run();
    return {};
  } catch (e) {
    if (e instanceof TeamError) return { error: e.message };
    throw e;
  }
}

/** Opening a link only shows a button, so that something which looks at links in messages doesn't use it up. */
export async function join(token: string): Promise<Result> {
  let id = "";
  const result = await trying(async () => {
    const g = await team().guests.join(String(token));
    await keepGuest(g);
    id = g.id;
  });
  if (result.error) return result;
  redirect(`/guest/${id}`);
}

export async function say(id: string, parentId: string | undefined, data: FormData): Promise<Result> {
  const secret = await guestSecret();
  const result = await trying(async () => {
    // Known to be them first, so nobody else can use up their turns.
    await team().guests.where(String(id), secret);
    if (!(await spamGuard.guests.hit(String(id), POSTS_PER_HOUR)).allowed) throw new TeamError("invalid", "That's a lot of messages in an hour. Try again later.");
    await team().guests.post(String(id), secret, String(data.get("body") ?? ""), parentId && String(parentId));
  });
  if (!result.error) revalidatePath(`/guest/${id}`);
  return result;
}
export async function unsay(id: string, messageId: string): Promise<Result> {
  const secret = await guestSecret();
  const result = await trying(() => team().guests.unsay(String(id), secret, String(messageId)));
  if (!result.error) revalidatePath(`/guest/${id}`);
  return result;
}
