import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DEV_WORKSPACE_ID } from "@platform/auth";
import { spam } from "@platform/docket/server";
import { ActionForm } from "@/components/forms";
import { forgetDevice } from "@/lib/push-device";
import { accounts, auth, currentSession, spamGuard, visitorIp } from "@/lib/platform";
import { readHalfway, setHalfway, setSession } from "@/lib/session-cookie";
import { signOut } from "../settings/actions";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

/** STAND-IN: pick a seeded person. Only without a list of people, which it never is in production. */
async function pick(formData: FormData) {
  "use server";
  const a = auth();
  if ("hasPeople" in a) return;
  const userId = String(formData.get("userId") ?? "");
  await setSession(a.signIn(userId), null);
  await forgetDevice(userId);
  redirect("/today");
}

async function signIn(formData: FormData): Promise<{ error?: string } | void> {
  "use server";
  const a = accounts();
  if (!a) return;
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 254);
  const hit = (what: string, who: string, limit: number) => spamGuard.signIns.hit(spam.visitorKey(spamGuard.secret(), what, who), limit).allowed;
  const ip = await visitorIp();
  // By both, so that someone guessing can't lock out the person whose address it is.
  if (!hit("sign-in from", ip, 100) || !hit("sign-in", `${ip} ${email}`, 10)) return { error: "Too many tries. Wait an hour, or ask an admin for a new password." };
  const done = await a.signIn(email, String(formData.get("password") ?? ""));
  if (!done) return { error: "That email address and password don't go together." };
  if ("pending" in done) {
    await setHalfway(done.pending);
    redirect("/sign-in");
  }
  await enter(done.cookie);
}

/** The second step, for people who use codes. */
async function giveCode(formData: FormData): Promise<{ error?: string } | void> {
  "use server";
  const a = accounts();
  const pending = await readHalfway();
  const who = a?.halfway(pending);
  if (!a || !who) redirect("/sign-in");
  // By person: whoever gets here has the password already, from wherever they are.
  if (!spamGuard.proofs.hit(spam.visitorKey(spamGuard.secret(), "code", who), 10).allowed) return { error: "Too many tries. Wait an hour." };
  const value = a.finishSignIn(pending, String(formData.get("code") ?? ""));
  if (!value) return { error: "That code isn't right, or has been used. Try the next one the app shows." };
  await setHalfway(null);
  await enter(value);
}
async function startAgain() {
  "use server";
  await setHalfway(null);
  redirect("/sign-in");
}

async function enter(value: string): Promise<never> {
  await setSession(value);
  await forgetDevice(auth().sessionFromCookie(value)?.user.id);
  redirect("/today");
}

function LegalLinks() {
  return (
    <p className="note">
      <a href="/privacy">Privacy policy</a> · <a href="/terms">Terms of use</a>
    </p>
  );
}

export default async function SignIn() {
  const a = auth();
  if (!("hasPeople" in a))
    return (
      <>
        <h1>Sign in as…</h1>
        <p className="note">Development sign-in. Choose a seeded person to see the platform as they would.</p>
        <form action={pick} className="people">
          {a.listWorkspaceMembers(DEV_WORKSPACE_ID).map((m) => (
            <button key={m.user.id} type="submit" name="userId" value={m.user.id}>
              {m.user.name} <span className="tag">· {m.role}</span>
            </button>
          ))}
        </form>
      </>
    );
  const session = await currentSession();
  if (session)
    return (
      <>
        <h1>{session.user.name}</h1>
        <p>You&apos;re signed in as {session.user.email}.</p>
        <form action={signOut}>
          <button>Sign out</button>
        </form>
        <LegalLinks />
      </>
    );
  const who = a.halfway(await readHalfway());
  if (who)
    return (
      <>
        <h1>Enter your code</h1>
        <p className="note">Signing in as {who}. Open your authenticator app for a six-digit code, or use one of your recovery codes.</p>
        <ActionForm action={giveCode} className="fields sign-in">
          <label>
            Code
            <input name="code" required autoComplete="one-time-code" autoCapitalize="none" spellCheck={false} maxLength={40} autoFocus />
          </label>
          <button className="button--primary">Sign in</button>
        </ActionForm>
        <form action={startAgain} className="sign-in__again">
          <button className="linky">Start again</button>
        </form>
      </>
    );
  return (
    <>
      <h1>Sign in</h1>
      {!a.hasPeople() && <p className="note">Nobody can sign in yet. Whoever runs this server has to add the first person: see docs/docker.md.</p>}
      <ActionForm action={signIn} className="fields sign-in">
        <label>
          Email
          <input name="email" type="email" required autoComplete="username" autoFocus />
        </label>
        <label>
          Password
          <input name="password" type="password" required autoComplete="current-password" />
        </label>
        <button className="button--primary">Sign in</button>
      </ActionForm>
      <LegalLinks />
    </>
  );
}
