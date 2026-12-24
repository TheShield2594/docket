import "server-only";
import { cookies } from "next/headers";
import { team } from "./platform";

/**
 * Which device this browser is, and whose. Its service worker shows nothing without this cookie
 * (see `api/notifications/devices`), so taking it away stops notifications here even while the
 * database can't be reached.
 */
const COOKIE = "push_device";

async function read(): Promise<{ id: string; userId: string } | null> {
  const [id, userId] = (await cookies()).get(COOKIE)?.value.split(" ") ?? [];
  return id && userId ? { id, userId } : null;
}
export const thisDevice = async (): Promise<string | undefined> => (await read())?.id;

export async function rememberDevice(id: string, userId: string): Promise<void> {
  (await cookies()).set(COOKIE, `${id} ${userId}`, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 400 * 86_400 });
}

/** Stops notifications in this browser, unless they're for the person who's now signed in to it. */
export async function forgetDevice(unlessOf?: string): Promise<void> {
  const device = await read();
  if (!device) return;
  // Browsers forget cookies after 400 days, so it's set afresh.
  if (device.userId === unlessOf) return rememberDevice(device.id, device.userId);
  (await cookies()).delete(COOKIE);
  try {
    await team().notices.forgetDevice(device.id);
  } catch (e) {
    // Signing in and out has to work whatever happens here.
    console.error("Couldn't forget a browser that got notifications:", e);
  }
}
