import "server-only";
import { createDevAuth, devMembers, SESSION_COOKIE, type Session } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { ModuleRegistry } from "@platform/core";
import { connect, type DbHandle } from "@platform/db";
import { docketModule } from "@platform/docket/module";
import { createFormService, type FormService } from "@platform/docket/server";
import { cookies } from "next/headers";

/**
 * The platform's services for this process. Each is a stand-in (see
 * packages/platform-*) until the real platform exists.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set. Copy .env.example to .env.local and fill it in.`);
  return value;
}

const g = globalThis as typeof globalThis & { __platformDb?: DbHandle };

/** One connection pool per process, kept across dev hot reloads. */
export function db(): DbHandle["db"] {
  g.__platformDb ??= connect({ url: required("DATABASE_URL") });
  return g.__platformDb.db;
}

export const modules = new ModuleRegistry().register(docketModule);

let authInstance: ReturnType<typeof createDevAuth> | undefined;
export function auth() {
  authInstance ??= createDevAuth({
    secret: required("SESSION_SECRET"),
    members: devMembers,
    allowInProduction: process.env.PLATFORM_DEV_AUTH === "allow",
  });
  return authInstance;
}

export const billing = createMemoryBilling();

/** The signed-in person, or null. */
export async function currentSession(): Promise<Session | null> {
  const jar = await cookies();
  return auth().sessionFromCookie(jar.get(SESSION_COOKIE)?.value);
}

let formService: FormService | undefined;
export function formsService(): FormService {
  formService ??= createFormService({ db: db(), auth: auth() });
  return formService;
}
