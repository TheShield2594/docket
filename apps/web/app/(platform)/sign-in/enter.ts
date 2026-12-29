import "server-only";
import type { SignedIn } from "@platform/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { auth } from "@/lib/platform";
import { forgetDevice } from "@/lib/push-device";
import { setHalfway, setSession } from "@/lib/session-cookie";

export const userAgent = async (): Promise<string> => (await headers()).get("user-agent") ?? "";
export async function enter(value: string, days?: null): Promise<never> {
  await setSession(value, days);
  await forgetDevice(auth().sessionFromCookie(value)?.user.id);
  redirect("/today");
}
/** Signs them in, or on to the second step. */
export async function goOn(done: SignedIn): Promise<never> {
  if ("cookie" in done) return enter(done.cookie);
  await setHalfway(done.pending);
  redirect("/sign-in");
}
