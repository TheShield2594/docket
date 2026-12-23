import "server-only";
import { cookies } from "next/headers";
import { validZone } from "./dates";

/** The visitor's time zone, which the shell keeps in a cookie. UTC until it's known. */
export async function timeZone(): Promise<string> {
  const value = (await cookies()).get("tz")?.value;
  return validZone(value ? decodeURIComponent(value) : undefined);
}
