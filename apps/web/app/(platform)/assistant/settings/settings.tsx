"use client";

import { OWNABLE, SHAREABLE } from "@platform/llm/model";
import type { AssistantSettings } from "@platform/team/server";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { saveSettings } from "../actions";
import { labelOf, ProviderFields } from "../provider-fields";

export function Settings({ settings: s }: { settings: AssistantSettings }) {
  const [provider, setProvider] = useState(s.provider ?? "anthropic");
  const [each, setEach] = useState(s.provider === null);
  return (
    <ActionForm action={saveSettings} className="fields">
      <label className="check">
        <input type="checkbox" name="enabled" defaultChecked={s.enabled} /> Turn on the assistant for everyone in the workspace
      </label>
      <p className="note">While it&apos;s off, nothing is sent to any AI provider. Turning it off also stops questions being answered.</p>
      <fieldset>
        <legend>Who provides it</legend>
        <label className="check">
          <input type="radio" name="who" value="one" checked={!each} onChange={() => setEach(false)} /> One subscription or key for everyone
        </label>
        <label className="check">
          <input type="radio" name="who" value="each" checked={each} onChange={() => setEach(true)} /> Each person uses their own
        </label>
      </fieldset>
      {each ? (
        <fieldset>
          <legend>Providers people may use</legend>
          <p className="note">Each person chooses one of these, and adds their own key or plan. What the assistant looks up for them is sent there, so allow only providers you trust with it.</p>
          <div className="check-grid">
            {OWNABLE.map((p) => (
              <label key={p} className="check">
                <input type="checkbox" name="people" value={p} defaultChecked={!s.people.length || s.people.includes(p)} /> {labelOf(p)}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <ProviderFields options={SHAREABLE} value={provider} onChange={setProvider} saved={s} />
      )}
      <fieldset>
        <legend>Never send any provider</legend>
        <label className="check">
          <input type="checkbox" name="excludeMail" defaultChecked={s.excludeMail} /> Mail
        </label>
        <label className="check">
          <input type="checkbox" name="excludePrivate" defaultChecked={s.excludePrivate} /> Private notes, canvases, databases, files, events, mailboxes, channels and direct messages
        </label>
        <label className="check">
          <input type="checkbox" name="excludeResponses" defaultChecked={s.excludeResponses} /> Form responses
        </label>
      </fieldset>
      <p className="note">This is about where things are kept. Words someone has copied from a mail into a task, or types into a question, are still sent.</p>
      <button className="button--primary">Save</button>
    </ActionForm>
  );
}
