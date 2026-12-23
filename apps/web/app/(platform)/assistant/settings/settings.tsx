"use client";

import type { AssistantSettings } from "@platform/team/server";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { saveSettings } from "../actions";

export function Settings({ settings: s }: { settings: AssistantSettings }) {
  const [provider, setProvider] = useState(s.provider);
  const hosted = provider === "anthropic";
  return (
    <ActionForm action={saveSettings} className="fields">
      <label className="check">
        <input type="checkbox" name="enabled" defaultChecked={s.enabled} /> Turn on the assistant for everyone in the workspace
      </label>
      <p className="note">While it&apos;s off, nothing is sent to any AI provider. Turning it off also stops questions being answered.</p>
      <label>
        Provider
        <select name="provider" value={provider} onChange={(e) => setProvider(e.target.value as AssistantSettings["provider"])}>
          <option value="anthropic">Anthropic (Claude)</option>
          <option value="compatible">Your own server, or another with the OpenAI chat API</option>
        </select>
      </label>
      {!hosted && (
        <label>
          Address
          <input name="baseUrl" type="url" defaultValue={s.baseUrl} required placeholder="http://localhost:11434/v1" autoComplete="off" />
        </label>
      )}
      <label>
        Model
        <input name="model" key={provider} defaultValue={provider === s.provider ? s.model : hosted ? "claude-opus-5-6" : ""} required autoComplete="off" spellCheck={false} />
      </label>
      {hosted && <p className="note">Claude Opus 5.6 needs an Anthropic account that keeps data for 30 days. If a Claude model declines a question, Anthropic may answer it with another of its models.</p>}
      <label>
        API key
        <input name="key" type="password" autoComplete="off" required={hosted && !(s.hasKey && s.provider === "anthropic")} placeholder={s.hasKey && provider === s.provider ? "Saved. Leave empty to keep it." : ""} />
      </label>
      <p className="note">Kept encrypted. It&apos;s forgotten if you change the provider or address.{!hosted && " Leave it empty if your server doesn't use one."}</p>
      <fieldset>
        <legend>Never send the provider</legend>
        <label className="check">
          <input type="checkbox" name="excludeMail" defaultChecked={s.excludeMail} /> Mail
        </label>
        <label className="check">
          <input type="checkbox" name="excludePrivate" defaultChecked={s.excludePrivate} /> Private notes, canvases, files, events, mailboxes, channels and direct messages
        </label>
        <label className="check">
          <input type="checkbox" name="excludeResponses" defaultChecked={s.excludeResponses} /> Docket responses
        </label>
      </fieldset>
      <p className="note">This is about where things are kept. Words someone has copied from a mail into a task, or types into a question, are still sent.</p>
      <button className="button--primary">Save</button>
    </ActionForm>
  );
}
