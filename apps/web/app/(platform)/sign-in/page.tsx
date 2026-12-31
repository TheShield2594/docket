import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DEV_WORKSPACE_ID } from "@platform/auth";
import { spam } from "@platform/docket/server";
import { ActionForm } from "@/components/forms";
import { accounts, auth, currentSession, heldSession, platformMail, spamGuard, visitorIp, workspace } from "@/lib/platform";
import { readHalfway, setHalfway } from "@/lib/session-cookie";
import { Codes } from "../settings/account";
import { signOut } from "../settings/actions";
import { enter, goOn, userAgent } from "./enter";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

/** STAND-IN: pick a seeded person. Only without a list of people, which it never is in production. */
async function pick(formData: FormData) {
  "use server";
  const a = auth();
  if ("hasPeople" in a) return;
  const userId = String(formData.get("userId") ?? "");
  await enter(a.signIn(userId), null);
}

async function signIn(formData: FormData): Promise<{ error?: string } | void> {
  "use server";
  const a = accounts();
  if (!a) return;
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 254);
  const hit = async (what: string, who: string, limit: number) => (await spamGuard.signIns.hit(spam.visitorKey(spamGuard.secret(), what, who), limit)).allowed;
  const ip = await visitorIp();
  // By both, so that someone guessing can't lock out the person whose address it is.
  if (!(await hit("sign-in from", ip, 100)) || !(await hit("sign-in", `${ip} ${email}`, 10))) return { error: "Too many tries. Wait an hour, or ask an admin for a new password." };
  const done = await a.signIn(email, String(formData.get("password") ?? ""), await userAgent());
  if (!done) return { error: "That email address and password don't go together." };
  await goOn(done);
}

/** The second step, for people who use codes. */
async function giveCode(formData: FormData): Promise<{ error?: string } | void> {
  "use server";
  const a = accounts();
  const pending = await readHalfway();
  const who = a?.halfway(pending);
  if (!a || !who) redirect("/sign-in");
  // By person: whoever gets here has the password already, from wherever they are.
  if (!(await spamGuard.proofs.hit(spam.visitorKey(spamGuard.secret(), "code", who), 10)).allowed) return { error: "Too many tries. Wait an hour." };
  const value = a.finishSignIn(pending, String(formData.get("code") ?? ""), await userAgent());
  if (!value) return { error: "That code isn't right, or has been used. Try the next one the app shows." };
  await setHalfway(null);
  await enter(value);
}
async function startAgain() {
  "use server";
  await setHalfway(null);
  redirect("/sign-in");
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
        <LegalLinks />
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
  if (await heldSession())
    return (
      <>
        <h1>Set up two-step sign-in</h1>
        <p className="note">Everyone in {workspace().name ?? "this workspace"} has to use it. It takes a minute, and an authenticator app on your phone.</p>
        <Codes on={false} left={0} first />
        <form action={signOut} className="sign-in__again">
          <button className="linky">Sign out</button>
        </form>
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
      <p className="sign-in__again">
        <a href="/sign-in/forgot">Forgotten your password?</a>
      </p>
      <LegalLinks />
    </>
  );
}
