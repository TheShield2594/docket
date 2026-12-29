import type { Theme } from "@platform/auth";
import type { Metadata } from "next";
import { ActionForm } from "@/components/forms";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { accounts } from "@/lib/platform";
import { setTheme, setTimeZone } from "../actions";
import { Shortcuts } from "./look";

export const metadata: Metadata = { title: "Look and time" };

const LOOKS: [Theme, string][] = [["dark", "Dark"], ["light", "Light"], ["device", "The same as this device"]];

export default async function LookPage() {
  const session = await requireSession();
  const a = accounts();
  const { theme = "dark", tz = "" } = a?.prefs(session) ?? {};
  const zones = Intl.supportedValuesOf("timeZone");
  return (
    <SettingsFrame current="/settings/look" className="settings">
      <h1>Look and time</h1>
      {!a && <p className="flash">This is the development sign-in, which keeps no settings for the look or time zone.</p>}
      {a && (
        <>
          <section className="block" aria-labelledby="look-h">
            <h2 id="look-h">Look</h2>
            <ActionForm action={setTheme} auto className="fields" role="radiogroup" aria-labelledby="look-h">
              {LOOKS.map(([value, name]) => (
                <label key={value} className="check">
                  <input type="radio" name="theme" value={value} defaultChecked={theme === value} /> {name}
                </label>
              ))}
            </ActionForm>
            <p className="note">It goes with you to every browser. Canvases and calls stay dark.</p>
          </section>
          <section className="block" aria-labelledby="time-h">
            <h2 id="time-h">Time zone</h2>
            <ActionForm action={setTimeZone} auto className="fields">
              <label>
                Show times in
                <select name="tz" defaultValue={tz}>
                  <option value="">Wherever this browser is</option>
                  {tz && !zones.includes(tz) && <option>{tz}</option>}
                  {zones.map((z) => (
                    <option key={z} value={z}>
                      {z.replaceAll("_", " ")}
                    </option>
                  ))}
                </select>
              </label>
            </ActionForm>
          </section>
        </>
      )}
      <section className="block" aria-labelledby="keys-h">
        <h2 id="keys-h">Keyboard</h2>
        <Shortcuts />
        <p className="note">Press ? anywhere for a list of them.</p>
      </section>
    </SettingsFrame>
  );
}
