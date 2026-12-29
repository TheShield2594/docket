import { PASSWORD_MIN } from "@platform/auth";
import type { Metadata } from "next";
import { Avatar } from "@/components/avatar";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { accounts, auth } from "@/lib/platform";
import { Codes, PasswordForm, Picture } from "./account";
import { rename, signOut, signOutOthers } from "./actions";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const session = await requireSession();
  const { user } = session;
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const a = accounts();
  const security = a?.security(session);
  return (
    <SettingsFrame current="/settings" className="settings">
      <h1>Your account</h1>
      {!security && (
        <p className="flash">
          This is the development sign-in, so there&apos;s no account to change here. <Link href="/sign-in">Sign in as someone else</Link>
        </p>
      )}
      <section className="block" aria-labelledby="you-h">
        <h2 id="you-h">You</h2>
        {security ? (
          <>
            <Picture has={!!user.picture}>
              <Avatar {...user} size={72} />
            </Picture>
            <ActionForm action={rename} className="fields" key={user.name}>
              <label>
                Name
                <input name="name" required maxLength={100} defaultValue={user.name} autoComplete="name" />
              </label>
              <button>Save name</button>
            </ActionForm>
          </>
        ) : (
          <p>{user.name}</p>
        )}
        <p className="note">
          You sign in as {user.email}, and are {role === "viewer" ? "a" : "an"} {role}. {role === "admin" ? "Change either under People." : "An admin can change either."}
        </p>
      </section>
      {security && (
        <>
          <section className="block" aria-labelledby="password-h">
            <h2 id="password-h">Password</h2>
            <PasswordForm email={user.email} min={PASSWORD_MIN} />
          </section>
          <section className="block" aria-labelledby="codes-h">
            <h2 id="codes-h">Two-step sign-in</h2>
            <Codes on={security.codes} left={security.recoveryLeft} />
          </section>
        </>
      )}
      <section className="block" aria-labelledby="out-h">
        <h2 id="out-h">Signing out</h2>
        <div className="inline">
          <form action={signOut}>
            <button>Sign out</button>
          </form>
          {security && (
            <ActionButton action={signOutOthers} confirm="Sign out every other browser and device you're signed in on?">
              Sign out everywhere else
            </ActionButton>
          )}
        </div>
      </section>
    </SettingsFrame>
  );
}
