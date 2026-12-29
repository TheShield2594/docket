import "server-only";
import type { Clock } from "@platform/auth";
import { cookies } from "next/headers";
import { validZone } from "./dates";
import { accounts, auth, currentSession } from "./platform";

/** The visitor's time zone: the one they've chosen, or the browser's, which the shell keeps in a cookie. UTC until it's known. */
export async function timeZone(): Promise<string> {
  const session = await currentSession();
  const chosen = session && accounts()?.prefs(session).tz;
  if (chosen) return validZone(chosen);
  const value = (await cookies()).get("tz")?.value;
  return validZone(value ? decodeURIComponent(value) : undefined);
}

/** How the visitor wants times written. 12 hours unless they've chosen otherwise. Browser components have `useClock`. */
export async function hourClock(): Promise<Clock> {
  const session = await currentSession();
  return session ? auth().clockOf(session.user.id) : "12";
}
