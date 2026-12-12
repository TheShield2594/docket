import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { DEV_WORKSPACE_ID, SESSION_COOKIE } from "@platform/auth";
import { auth } from "@/lib/platform";

export const metadata: Metadata = { title: "Sign in (development)" };

/** STAND-IN: pick a seeded person. The real platform's sign-in replaces this page. */
async function signIn(formData: FormData) {
  "use server";
  const userId = String(formData.get("userId") ?? "");
  const jar = await cookies();
  jar.set(SESSION_COOKIE, auth().signIn(userId), { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/" });
  redirect("/docket");
}

export default function DevSignIn() {
  const members = auth().listWorkspaceMembers(DEV_WORKSPACE_ID);
  return (
    <>
      <h1>Sign in as…</h1>
      <p className="note">Development sign-in. Choose a seeded person to see the platform as they would.</p>
      <form action={signIn} className="people">
        {members.map((m) => (
          <button key={m.user.id} type="submit" name="userId" value={m.user.id}>
            {m.user.name} <span className="tag">· {m.role}</span>
          </button>
        ))}
      </form>
    </>
  );
}
