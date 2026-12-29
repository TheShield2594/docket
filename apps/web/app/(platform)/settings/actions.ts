"use server";

import { SESSION_COOKIE, type Session } from "@platform/auth";
import { spam } from "@platform/docket/server";
import { encode } from "uqr";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { attempt, text, type Result } from "@/lib/actions";
import { messageOf, requireSession } from "@/lib/guard";
import { pictureKey } from "@/lib/picture";
import { mustHaveAccounts, spamGuard, storage } from "@/lib/platform";
import { forgetDevice } from "@/lib/push-device";
import { setSession } from "@/lib/session-cookie";

/** What an action has to show, or why it couldn't. */
export type Shown<T> = (T & { error?: undefined }) | { error: string };

async function show<T extends object>(run: (s: Session) => Promise<T>): Promise<Shown<T>> {
  const session = await requireSession();
  try {
    const shown = await run(session);
    revalidatePath("/", "layout");
    return shown;
  } catch (e) {
    return { error: messageOf(e) };
  }
}

/** Someone at a browser that was left signed in shouldn't be able to guess the password. */
const tries = (s: Session): boolean => spamGuard.proofs.hit(spam.visitorKey(spamGuard.secret(), "password", s.user.id), 10).allowed;
const TOO_MANY = { error: "Too many tries. Wait an hour." };
/** Runs a change that needs the password, and signs this browser in again with what it returns. */
async function withPassword(run: (s: Session) => Promise<string>): Promise<Result> {
  if (!tries(await requireSession())) return TOO_MANY;
  return attempt(async (s) => setSession(await run(s)));
}

export async function signOut() {
  (await cookies()).delete(SESSION_COOKIE);
  await forgetDevice();
  redirect("/sign-in");
}

export async function rename(data: FormData): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().rename(s, text(data, "name")));
}
export async function removePicture(): Promise<Result> {
  return attempt(async (s) => {
    const had = mustHaveAccounts().setPicture(s, null);
    if (had) await storage().deleteObject(pictureKey(had));
  });
}
export async function changePassword(data: FormData): Promise<Result> {
  if (text(data, "next") !== text(data, "again")) return { error: "The two new passwords aren't the same." };
  return withPassword((s) => mustHaveAccounts().changePassword(s, text(data, "current"), text(data, "next")));
}
export async function signOutOthers(): Promise<Result> {
  return attempt(async (s) => setSession(mustHaveAccounts().signOutOthers(s)));
}

/** The square's side and its dark parts as an SVG path, so that nothing is sent to anyone to draw it. */
function qr(uri: string): { side: number; path: string } {
  const { data, size } = encode(uri, { border: 4 });
  return { side: size, path: data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("") };
}
export async function offerCodes(): Promise<Shown<{ setup: string; secret: string; qr: { side: number; path: string } }>> {
  const session = await requireSession();
  try {
    const { setup, secret, uri } = mustHaveAccounts().offerCodes(session);
    return { setup, secret, qr: qr(uri) };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
export async function turnOnCodes(setup: string, data: FormData): Promise<Shown<{ recovery: string[] }>> {
  if (!tries(await requireSession())) return TOO_MANY;
  return show(async (s) => {
    const { cookie, recovery } = await mustHaveAccounts().turnOnCodes(s, setup, text(data, "code"), text(data, "password"));
    await setSession(cookie);
    return { recovery };
  });
}
export async function newRecoveryCodes(data: FormData): Promise<Shown<{ recovery: string[] }>> {
  if (!tries(await requireSession())) return TOO_MANY;
  return show(async (s) => ({ recovery: await mustHaveAccounts().newRecoveryCodes(s, text(data, "password")) }));
}
export async function turnOffCodes(data: FormData): Promise<Result> {
  return withPassword((s) => mustHaveAccounts().turnOffCodes(s, text(data, "password")));
}

/** For admins. Whether someone is one is checked where the change is made. */
export interface NewPassword {
  name: string;
  email: string;
  password: string;
}
export async function addPerson(data: FormData): Promise<Shown<NewPassword>> {
  return show(async (s) => {
    const { user, password } = await mustHaveAccounts().add(s, { name: text(data, "name"), email: text(data, "email"), role: text(data, "role") });
    return { name: user.name, email: user.email, password };
  });
}
export async function editPerson(id: string, data: FormData): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().edit(s, id, { name: text(data, "name"), email: text(data, "email"), role: text(data, "role") }));
}
export async function resetPassword(id: string): Promise<Shown<NewPassword>> {
  return show(async (s) => {
    const a = mustHaveAccounts();
    const password = await a.resetPassword(s, id);
    const { user } = a.accounts(s).find((p) => p.user.id === id)!;
    return { name: user.name, email: user.email, password };
  });
}
export async function removeCodes(id: string): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().removeCodes(s, id));
}
export async function removePerson(id: string): Promise<Result> {
  return attempt(async (s) => {
    const picture = mustHaveAccounts().remove(s, id);
    if (picture) await storage().deleteObject(pictureKey(picture));
  });
}
