"use client";

import { useState, useTransition } from "react";
import { ActionButton, ActionForm, reach } from "@/components/forms";
import { disconnect, finishConnect, startConnect } from "./actions";

/** Connects a person's own ChatGPT account. */
export function Connect({ email }: { email: string | undefined }) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const begin = (another: boolean) =>
    start(async () => {
      const result: { error?: string; url?: string } | void = await reach(() => startConnect(another));
      setError(result?.error);
      setUrl(result?.url);
    });
  return (
    <section className="connect" aria-labelledby="connect-h">
      <h2 id="connect-h">Connect your ChatGPT account</h2>
      <p>The assistant here uses each person&apos;s own ChatGPT plan. Yours is only used for your questions, and nobody else here can use it. Your ChatGPT conversations aren&apos;t shared.</p>
      {url ? (
        <ActionForm action={finishConnect} className="fields">
          <ol>
            <li>
              <a href={url} target="_blank" rel="noopener noreferrer">
                Sign in at OpenAI
              </a>{" "}
              (opens a new tab), and allow your plan to be used.
            </li>
            <li>You&apos;ll end up at a page that doesn&apos;t load. That&apos;s expected.</li>
            <li>Copy that page&apos;s whole address, and paste it here.</li>
          </ol>
          <label>
            Address of the page you ended up at
            <input name="address" required autoComplete="off" spellCheck={false} placeholder="http://127.0.0.1:1455/auth/callback?code=…" />
          </label>
          <div className="inline">
            <button className="button--primary">Connect</button>
            <button type="button" onClick={() => setUrl(undefined)}>
              Cancel
            </button>
          </div>
        </ActionForm>
      ) : (
        <div className="inline">
          <button type="button" className="button--primary" disabled={pending} onClick={() => begin(false)}>
            Continue with ChatGPT{email && ` as ${email}`}
          </button>
          {email && (
            <button type="button" disabled={pending} onClick={() => begin(true)}>
              Use a different account
            </button>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export function Connected({ email }: { email: string }) {
  return (
    <p className="note">
      Your ChatGPT account{email && ` (${email})`} is connected.{" "}
      <a href="https://chatgpt.com/settings/usage" target="_blank" rel="noopener noreferrer">
        See or limit its usage
      </a>{" "}
      <ActionButton action={disconnect} className="quiet danger" confirm="Disconnect your ChatGPT account?">
        Disconnect
      </ActionButton>
    </p>
  );
}
