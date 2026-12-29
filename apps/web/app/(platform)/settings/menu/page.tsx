import { BASIC_APPS } from "@platform/auth";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { APPS, isShown } from "@/lib/menu";
import { accounts, team } from "@/lib/platform";
import { setApps, showApps } from "../actions";

export const metadata: Metadata = { title: "Apps in your menu" };

export default async function MenuPage() {
  const session = await requireSession();
  const a = accounts();
  const apps = a?.prefs(session).apps;
  const { enabled } = await team().assistant.status(session);
  return (
    <SettingsFrame current="/settings/menu" className="settings">
      <h1>Apps in your menu</h1>
      <p>Show only what you use. Nothing is deleted when you hide an app, links to it still open, and nobody else&apos;s menu changes.</p>
      {!a && <p className="flash">This is the development sign-in, which shows every app.</p>}
      {a && (
        <>
          <div className="inline">
            <ActionButton action={showApps.bind(null, [...BASIC_APPS])}>Just the basics</ActionButton>
            <ActionButton action={showApps.bind(null, null)}>Everything</ActionButton>
          </div>
          <ActionForm action={setApps} className="fields block" key={apps?.join() ?? "all"}>
            <fieldset>
              <legend>Show</legend>
              {APPS.map(({ id, name, what }) => (
                <label key={id} className="check menu-app">
                  <input type="checkbox" name="app" value={id} defaultChecked={isShown(apps, id)} />
                  <span>
                    {name}
                    <span className="note">{id === "assistant" && !enabled ? "Off in this workspace until an admin turns it on" : what}</span>
                  </span>
                </label>
              ))}
            </fieldset>
            <button className="button--primary">Save</button>
          </ActionForm>
        </>
      )}
    </SettingsFrame>
  );
}
