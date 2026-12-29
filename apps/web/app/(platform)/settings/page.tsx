import { PASSWORD_MIN } from "@platform/auth";
import type { Metadata } from "next";
import { Avatar } from "@/components/avatar";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { browserName } from "@/lib/browser-name";
import { brief } from "@/lib/dates";
import { accounts, auth, platformMail } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { Codes, EmailForm, PasswordForm, Picture } from "./account";
import { rename, signOut, signOutDevice, signOutOthers } from "./actions";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage() {
  const session = await requireSession();
  const { user } = session;
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const a = accounts();
  const security = a?.security(session);
  const devices = a?.devices(session) ?? [];
  const [tz, now] = [await timeZone(), new Date()];
  const clock = await hourClock();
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
          You sign in as {user.email}, and are {role === "viewer" ? "a" : "an"} {role}. {role === "admin" ? "Change your role under People." : "An admin can change your role."}
        </p>
        {security && <EmailForm email={user.email} proved={platformMail() !== null} />}
      </section>
      {security && (
        <>
          <section className="block" aria-labelledby="password-h">
            <h2 id="password-h">Password</h2>
            <PasswordForm email={user.email} min={PASSWORD_MIN} />
          </section>
          <section className="block" aria-labelledby="codes-h">
            <h2 id="codes-h">Two-step sign-in</h2>
            <Codes on={security.codes} left={security.recoveryLeft} must={!!a!.workspace().requireCodes} />
          </section>
        </>
      )}
      <section className="block" aria-labelledby="out-h">
        <h2 id="out-h">Where you&apos;re signed in</h2>
        {devices.length > 0 && (
          <ul className="rows">
            {devices.map((d) => (
              <li key={d.id} className="row">
                <span className="row__main">
                  {browserName(d.agent)}
                  <span className="row__sub">
                    Since {brief(d.at, tz, clock, now)}
                    {!d.here && `, last used around ${brief(d.used, tz, clock, now)}`}
                  </span>
                </span>
                {d.here ? <span className="kind">this one</span> : <ActionButton action={signOutDevice.bind(null, d.id)}>Sign out</ActionButton>}
              </li>
            ))}
          </ul>
        )}
        <div className="inline">
          <form action={signOut}>
            <button>Sign out</button>
          </form>
          {devices.length > 1 && (
            <ActionButton action={signOutOthers} confirm="Sign out every other browser and device you're signed in on?">
              Sign out everywhere else
            </ActionButton>
          )}
        </div>
      </section>
    </SettingsFrame>
  );
}
