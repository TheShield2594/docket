import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionButton, ActionForm } from "@/components/forms";
import { SettingsFrame } from "@/components/settings-frame";
import { fullDate } from "@/lib/dates";
import { requireSession } from "@/lib/guard";
import { pictureUrl } from "@/lib/picture";
import { accounts, auth } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { Picture } from "../account";
import { nameWorkspace, requireCodes } from "../actions";

export const metadata: Metadata = { title: "Workspace" };

export default async function WorkspacePage() {
  const session = await requireSession();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "admin") notFound();
  const a = accounts();
  if (!a)
    return (
      <SettingsFrame current="/settings/workspace">
        <h1>Workspace</h1>
        <p className="flash">This is the development sign-in, which has none of these settings. Set PLATFORM_PEOPLE_FILE to try them.</p>
      </SettingsFrame>
    );
  const { name = "", logo, requireCodes: must } = a.workspace();
  const without = a.accounts(session).filter((p) => !p.codes);
  const you = without.some((p) => p.user.id === session.user.id);
  const [history, tz] = [a.history(session), await timeZone()];
  const clock = await hourClock();
  return (
    <SettingsFrame current="/settings/workspace" className="settings">
      <h1>Workspace</h1>
      <section className="block" aria-labelledby="name-h">
        <h2 id="name-h">Name and logo</h2>
        <Picture has={!!logo} logo>
          {logo && <img className="logo" src={pictureUrl(logo)} alt="The logo now" width={72} height={72} />}
        </Picture>
        <ActionForm action={nameWorkspace} className="fields" key={name}>
          <label>
            Name
            <input name="name" maxLength={100} defaultValue={name} placeholder="Docket" autoComplete="organization" />
          </label>
          <button>Save name</button>
        </ActionForm>
        <p className="note">Both are at the top of the menu and on the sign-in page, so anyone who can reach that sees them.</p>
      </section>
      <section className="block" aria-labelledby="must-h">
        <h2 id="must-h">Two-step sign-in for everyone</h2>
        {must ? (
          <>
            <p>Required. Anyone without it sets it up when they next open Docket, before they see anything else.</p>
            <ActionButton action={requireCodes.bind(null, false)}>Stop requiring it</ActionButton>
          </>
        ) : (
          <>
            <p>
              Each person chooses for themselves. {without.length === 0 ? "Everyone has it on." : `${without.length === 1 ? "One person doesn't" : `${without.length} people don't`} have it on: ${without.map((p) => p.user.name).join(", ")}.`}
            </p>
            {you ? <p className="note">To require it, turn it on for yourself first, under Your account.</p> : (
              <ActionButton action={requireCodes.bind(null, true)} confirm={without.length ? "Require two-step sign-in? Everyone without it has to set it up before they can go on." : undefined}>
                Require it
              </ActionButton>
            )}
          </>
        )}
      </section>
      <section className="block" aria-labelledby="log-h">
        <h2 id="log-h">Changes to accounts</h2>
        {history.length === 0 ? <p className="note">Nothing yet.</p> : (
          <ul className="rows">
            {history.map((e, i) => (
              <li key={i} className="row">
                <span className="row__main server__what">
                  {e.by} {e.did}
                </span>
                <time className="note" dateTime={e.at}>
                  {fullDate(new Date(e.at), tz, clock)}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>
    </SettingsFrame>
  );
}
