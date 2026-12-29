import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DEV_WORKSPACE_ID, SESSION_COOKIE, SESSION_DAYS } from "@platform/auth";
import { spam } from "@platform/docket/server";
import { ActionForm } from "@/components/forms";
import { forgetDevice } from "@/lib/push-device";
import { auth, currentSession, spamGuard, visitorIp } from "@/lib/platform";

export const metadata: Metadata = { title: "Sign in" };
export const dynamic = "force-dynamic";

const cookie = { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" } as const;

/** STAND-IN: pick a seeded person. Only without a list of people, which it never is in production. */
async function pick(formData: FormData) {
  "use server";
  const a = auth();
  if ("hasPeople" in a) return;
  const userId = String(formData.get("userId") ?? "");
  (await cookies()).set(SESSION_COOKIE, a.signIn(userId), cookie);
  await forgetDevice(userId);
  redirect("/today");
}

async function signIn(formData: FormData): Promise<{ error?: string } | void> {
  "use server";
  const a = auth();
  if (!("hasPeople" in a)) return;
  const email = String(formData.get("email") ?? "").trim().toLowerCase().slice(0, 254);
  const hit = (what: string, who: string, limit: number) => spamGuard.signIns.hit(spam.visitorKey(spamGuard.secret(), what, who), limit).allowed;
  const ip = await visitorIp();
  // By both, so that someone guessing can't lock out the person whose address it is.
  if (!hit("sign-in from", ip, 100) || !hit("sign-in", `${ip} ${email}`, 10)) return { error: "Too many tries. Wait an hour, or ask an admin for a new password." };
  const value = await a.signIn(email, String(formData.get("password") ?? ""));
  if (!value) return { error: "That email address and password don't go together." };
  (await cookies()).set(SESSION_COOKIE, value, { ...cookie, maxAge: SESSION_DAYS * 86_400 });
  await forgetDevice(a.sessionFromCookie(value)?.user.id);
  redirect("/today");
}

async function signOut() {
  "use server";
  (await cookies()).delete(SESSION_COOKIE);
  await forgetDevice();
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
