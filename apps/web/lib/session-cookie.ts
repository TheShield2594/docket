import "server-only";
import { SESSION_COOKIE, SESSION_DAYS } from "@platform/auth";
import { cookies } from "next/headers";

const base = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" } as const;

/** Signs this browser in. The development stand-in's lasts until the browser is closed. */
export async function setSession(value: string, days: number | null = SESSION_DAYS): Promise<void> {
  (await cookies()).set(SESSION_COOKIE, value, days === null ? base : { ...base, maxAge: days * 86_400 });
}

/** Between giving a password and giving a code. */
const HALFWAY = "platform_second";
const halfway = { ...base, path: "/sign-in" };
export const readHalfway = async (): Promise<string | undefined> => (await cookies()).get(HALFWAY)?.value;
export async function setHalfway(value: string | null): Promise<void> {
  (await cookies()).set(HALFWAY, value ?? "", { ...halfway, maxAge: value ? 300 : 0 });
}
