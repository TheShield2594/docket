"use server";

import { AccountError, CLOCKS, SESSION_COOKIE, THEMES, type Clock, type Session, type Theme } from "@platform/auth";
import { spam } from "@platform/docket/server";
import { encode } from "uqr";
import { revalidatePath } from "next/cache";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { sendInvitation, sendProof } from "@/lib/account-mail";
import { attempt, text, type Result } from "@/lib/actions";
import { validZone } from "@/lib/dates";
import { messageOf, requireSession } from "@/lib/guard";
import { chosenApps } from "@/lib/menu";
import { pictureKey } from "@/lib/picture";
import { currentSession, heldSession, mustHaveAccounts, platformMail, spamGuard, storage } from "@/lib/platform";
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
const tries = async (s: Session): Promise<boolean> => (await spamGuard.proofs.hit(spam.visitorKey(spamGuard.secret(), "password", s.user.id), 10)).allowed;
const TOO_MANY = { error: "Too many tries. Wait an hour." };
/** Runs a change that needs the password. */
async function withPassword(run: (s: Session) => Promise<unknown>): Promise<Result> {
  if (!(await tries(await requireSession()))) return TOO_MANY;
  return attempt(run);
}
/** Whoever is setting up two-step sign-in, which they may have to do before anything else. */
const settingUp = async (): Promise<Session> => (await heldSession()) ?? requireSession();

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
  return withPassword(async (s) => setSession(await mustHaveAccounts().changePassword(s, text(data, "current"), text(data, "next"))));
}
export async function signOutOthers(): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().signOutOthers(s));
}
export async function signOutDevice(id: string): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().signOutDevice(s, id));
}
/** With mail, the new address has to be confirmed first, through a link. */
export async function changeEmail(data: FormData): Promise<Shown<{ sentTo?: string }>> {
  if (!(await tries(await requireSession()))) return TOO_MANY;
  return show(async (s) => {
    const to = text(data, "email").trim();
    const token = await mustHaveAccounts().changeEmail(s, to, text(data, "password"), platformMail() !== null);
    if (token === null) return {};
    if (!(await sendProof(to, token))) throw new AccountError("The link couldn't be sent to that address. Check it, or try again later.");
    return { sentTo: to };
  });
}
export async function setTheme(data: FormData): Promise<Result> {
  const theme = text(data, "theme") as Theme;
  if (!THEMES.includes(theme)) return { error: "Choose one of the themes." };
  return attempt(async (s) => mustHaveAccounts().setPrefs(s, { theme }));
}
export async function setClock(data: FormData): Promise<Result> {
  const clock = text(data, "clock") as Clock;
  if (!CLOCKS.includes(clock)) return { error: "Choose a 12-hour or a 24-hour clock." };
  return attempt(async (s) => mustHaveAccounts().setPrefs(s, { clock }));
}
export async function setTimeZone(data: FormData): Promise<Result> {
  const tz = text(data, "tz");
  if (tz && validZone(tz) !== tz) return { error: "Choose one of the time zones." };
  return attempt(async (s) => mustHaveAccounts().setPrefs(s, { tz: tz || undefined }));
}

export async function setApps(data: FormData): Promise<Result> {
  return showApps(data.getAll("app").map(String));
}
/** Null for all of them. */
export async function showApps(ids: string[] | null): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().setPrefs(s, { apps: ids ? chosenApps(ids) : undefined }));
}

/** The square's side and its dark parts as an SVG path, so that nothing is sent to anyone to draw it. */
function qr(uri: string): { side: number; path: string } {
  const { data, size } = encode(uri, { border: 4 });
  return { side: size, path: data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("") };
}
export async function offerCodes(): Promise<Shown<{ setup: string; secret: string; qr: { side: number; path: string } }>> {
  const session = await settingUp();
  try {
    const { setup, secret, uri } = mustHaveAccounts().offerCodes(session);
    return { setup, secret, qr: qr(uri) };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
export async function turnOnCodes(setup: string, data: FormData): Promise<Shown<{ recovery: string[] }>> {
  const s = await settingUp();
  if (!(await tries(s))) return TOO_MANY;
  const had = await currentSession();
  try {
    const recovery = await mustHaveAccounts().turnOnCodes(s, setup, text(data, "code"), text(data, "password"));
    // The sign-in page would go on without having shown the recovery codes.
    if (had) revalidatePath("/", "layout");
    return { recovery };
  } catch (e) {
    return { error: messageOf(e) };
  }
}
export async function newRecoveryCodes(data: FormData): Promise<Shown<{ recovery: string[] }>> {
  if (!(await tries(await requireSession()))) return TOO_MANY;
  return show(async (s) => ({ recovery: await mustHaveAccounts().newRecoveryCodes(s, text(data, "password")) }));
}
export async function turnOffCodes(data: FormData): Promise<Result> {
  return withPassword((s) => mustHaveAccounts().turnOffCodes(s, text(data, "password")));
}

/** For admins. Whether someone is one is checked where the change is made. */
export interface NewPassword {
  name: string;
  email: string;
  /** Without one, they've been sent a link to choose it. */
  password?: string;
  /** The link couldn't be sent. */
  unsent?: boolean;
}
export async function addPerson(data: FormData): Promise<Shown<NewPassword>> {
  return show(async (s) => {
    const input = { name: text(data, "name"), email: text(data, "email"), role: text(data, "role") };
    if (text(data, "how") === "invite" && platformMail()) {
      const { user, token } = await mustHaveAccounts().invite(s, input);
      return { name: user.name, email: user.email, unsent: !(await sendInvitation(user.email, token, s.user.name)) };
    }
    const { user, password } = await mustHaveAccounts().add(s, input);
    return { name: user.name, email: user.email, password };
  });
}
export async function inviteAgain(id: string): Promise<Result> {
  return attempt(async (s) => {
    const { user, token } = mustHaveAccounts().inviteAgain(s, id);
    if (!(await sendInvitation(user.email, token, s.user.name))) throw new AccountError("The invitation couldn't be sent. Check the address, or make a password for them.");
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
export async function nameWorkspace(data: FormData): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().setWorkspace(s, { name: text(data, "name") }));
}
export async function removeLogo(): Promise<Result> {
  return attempt(async (s) => {
    const had = mustHaveAccounts().setWorkspace(s, { logo: null });
    if (had) await storage().deleteObject(pictureKey(had));
  });
}
export async function requireCodes(on: boolean): Promise<Result> {
  return attempt(async (s) => mustHaveAccounts().setWorkspace(s, { requireCodes: on }));
}
