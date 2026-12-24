"use client";

import { PROVIDER, PROVIDERS } from "@platform/llm/model";
import type { AssistantSettings } from "@platform/team/server";
import { useState } from "react";
import { ActionForm } from "@/components/forms";
import { saveSettings } from "../actions";

type Notes = Partial<Record<AssistantSettings["provider"], string>>;
const LABEL: Notes = {
  anthropic: "Anthropic (Claude)",
  openai: "OpenAI (API key)",
  chatgpt: "ChatGPT (each person's own plan)",
  "opencode-go": "OpenCode Go (subscription)",
  google: "Google (Gemini)",
  xai: "xAI (Grok)",
  ollama: "Ollama Cloud (subscription or pay as you go)",
  minimax: "MiniMax (subscription or pay as you go)",
  moonshot: "Moonshot (Kimi)",
  zai: "Z.ai (GLM)",
  compatible: "Your own server, or another with the OpenAI chat API",
};
const NOTE: Notes = {
  chatgpt: "Each person connects their own ChatGPT account on the Assistant page, and their questions use their own plan. OpenAI offers this for open-source apps and ones you run yourself. For a paid or hosted service, it asks you to apply first.",
  openrouter: "OpenRouter passes what's sent on to whoever runs the model you choose.",
  opencode: "Paid for as it's used. OpenCode passes what's sent on to whoever runs the model you choose. Its free models can't be used here.",
  "opencode-go": "Uses your OpenCode workspace's Go subscription. OpenCode means Go for coding agents and similar traffic, and watches for other use, so check that yours fits. If in doubt, use Zen.",
  ollama: "Runs open models on Ollama's servers. Pro and Max are for one person. If several people will ask questions, Ollama has a Team plan. For Ollama on your own computer, choose “Your own server”.",
  minimax: "Use the key from your M Plan to use that subscription, or a standard key to pay as you go.",
  zai: "Needs a standard API key. Z.ai doesn't allow its GLM Coding Plan to be used here.",
  vercel: "Vercel passes what's sent on to whoever runs the model you choose.",
};

export function Settings({ settings: s }: { settings: AssistantSettings }) {
  const [provider, setProvider] = useState(s.provider);
  const { key, keys, model, url } = PROVIDER[provider];
  const saved = s.hasKey && provider === s.provider;
  return (
    <ActionForm action={saveSettings} className="fields">
      <label className="check">
        <input type="checkbox" name="enabled" defaultChecked={s.enabled} /> Turn on the assistant for everyone in the workspace
      </label>
      <p className="note">While it&apos;s off, nothing is sent to any AI provider. Turning it off also stops questions being answered.</p>
      <label>
        Provider
        <select name="provider" value={provider} onChange={(e) => setProvider(e.target.value as AssistantSettings["provider"])}>
          {PROVIDERS.map((p) => (
            <option key={p} value={p}>
              {LABEL[p] ?? PROVIDER[p].name}
            </option>
          ))}
        </select>
      </label>
      {NOTE[provider] && <p className="note">{NOTE[provider]}</p>}
      {!url && (
        <label>
          Address
          <input name="baseUrl" type="url" defaultValue={s.baseUrl} required placeholder="http://localhost:11434/v1" autoComplete="off" />
        </label>
      )}
      <label>
        Model
        <input name="model" key={provider} defaultValue={provider === s.provider ? s.model : model} required autoComplete="off" spellCheck={false} />
      </label>
      {provider === "anthropic" && <p className="note">Claude Opus 5.6 needs an Anthropic account that keeps data for 30 days. If a Claude model declines a question, Anthropic may answer it with another of its models.</p>}
      {key !== "personal" && (
        <>
          <label>
            API key
            <input name="key" type="password" autoComplete="off" required={key === "required" && !saved} placeholder={saved ? "Saved. Leave empty to keep it." : ""} />
          </label>
          <p className="note">
            {keys && (
              <>
                <a href={keys} target="_blank" rel="noopener noreferrer">
                  Get a key from {PROVIDER[provider].name}
                </a>
                .{" "}
              </>
            )}
            Kept encrypted. It&apos;s forgotten if you change the provider or address.{key === "optional" && " Leave it empty if your server doesn't use one."}
          </p>
        </>
      )}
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
