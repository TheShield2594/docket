import "server-only";
import { AccessDenied, AccountError, type Session } from "@platform/auth";
import { FormError, InboxError } from "@platform/docket/server";
import { TeamError } from "@platform/team/server";
import { notFound, redirect } from "next/navigation";
import { currentSession } from "./platform";

/** The signed-in session, or a redirect to sign in. */
export async function requireSession(): Promise<Session> {
  const session = await currentSession();
  if (!session) redirect("/sign-in");
  return session;
}

/** Turns service errors into the right page: sign-in, 404 or a forbidden message. */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  try {
    return await p;
  } catch (e) {
    if ((e instanceof FormError || e instanceof InboxError || e instanceof TeamError) && e.code === "not_found") notFound();
    if (e instanceof AccessDenied) redirect("/sign-in");
    throw e;
  }
}

/** A user-facing message for an expected error, or rethrows anything else. */
export function messageOf(e: unknown): string {
  if (e instanceof FormError || e instanceof InboxError || e instanceof TeamError || e instanceof AccountError || e instanceof AccessDenied) return e.message;
  throw e;
}
