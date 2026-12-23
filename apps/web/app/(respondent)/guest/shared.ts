import "server-only";
import { cookies } from "next/headers";

/** Kept only for this guest's own pages, so someone can be a guest in several channels, and nothing else ever gets it. */
const COOKIE = "guest";
export const guestSecret = async (): Promise<string> => (await cookies()).get(COOKIE)?.value ?? "";
export async function keepGuest(g: { id: string; secret: string; expiresAt: Date }): Promise<void> {
  (await cookies()).set(COOKIE, g.secret, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: `/guest/${g.id}`, expires: g.expiresAt });
}
