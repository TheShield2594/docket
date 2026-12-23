import "server-only";
import type { Session } from "@platform/auth";
import { revalidatePath } from "next/cache";
import { messageOf, requireSession } from "./guard";

/** What a form action reports back. Nothing means it worked. */
export type Result = { error?: string } | void;

/** Runs a change as the signed-in person, turning expected problems into a message, then refreshes. */
export async function attempt(run: (s: Session) => Promise<unknown>): Promise<{ error?: string }> {
  const session = await requireSession();
  try {
    await run(session);
  } catch (e) {
    return { error: messageOf(e) };
  }
  revalidatePath("/", "layout");
  return {};
}

export const text = (data: FormData, key: string): string => String(data.get(key) ?? "");
/** The field's text if the form has that field at all, so a form can change just some of them. */
export const maybe = (data: FormData, key: string): string | undefined => (data.has(key) ? text(data, key) : undefined);
