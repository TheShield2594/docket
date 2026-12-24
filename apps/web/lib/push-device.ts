import "server-only";
import { cookies } from "next/headers";
import { team } from "./platform";

/** Which device this browser is, so that signing out stops its notifications. */
const COOKIE = "push_device";

export const thisDevice = async (): Promise<string | undefined> => (await cookies()).get(COOKIE)?.value;

export async function rememberDevice(id: string): Promise<void> {
  (await cookies()).set(COOKIE, id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 400 * 86_400 });
}

/** Stops notifications in this browser, unless they're for the person who's now signed in to it. */
export async function forgetDevice(unlessOf?: string): Promise<void> {
  const id = await thisDevice();
  if (!id) return;
  // Signing in and out has to work whatever happens here.
  await team()
    .notices.forgetDevice(id, unlessOf)
    .catch((e: unknown) => console.error("Couldn't stop notifications in a browser:", e));
}
