"use client";

import { useState, useTransition } from "react";
import { reach } from "@/components/forms";
import { CopyText } from "../copy-text";
import { addWebhook, newWebhookSecret, redeliver, testWebhook, type SecretResult } from "./actions";

export const EVENTS: readonly [string, string][] = [
  ["response.submitted", "A response arrives"],
  ["response.part_submitted", "A later person sends their part"],
  ["response.edited", "The respondent changes their answers"],
  ["response.status_changed", "Its stage changes"],
  ["response.decided", "A decision is recorded"],
  ["response.decision_undone", "A decision is undone"],
  ["response.assigned", "It's assigned, or unassigned"],
  ["response.closed", "It's closed"],
  ["response.reopened", "It's reopened"],
  ["response.deleted", "It's deleted"],
];

/** The address and the events, for a new webhook or one there is. */
export function WebhookFields({ id, url = "", events = ["response.submitted"] }: { id: string; url?: string; events?: readonly string[] }) {
  return (
    <>
      <p>
        <label htmlFor={`url-${id}`}>Address</label>
        <br />
        <input id={`url-${id}`} name="url" type="url" required defaultValue={url} placeholder="https://" maxLength={2000} style={{ width: "100%" }} />
      </p>
      <fieldset className="plain">
        <legend>Send it when</legend>
        {EVENTS.map(([event, words]) => (
          <div key={event}>
            <label>
              <input type="checkbox" name="event" value={event} defaultChecked={events.includes(event)} /> {words} <span className="tag">{event}</span>
            </label>
          </div>
        ))}
      </fieldset>
    </>
  );
}

function Secret({ secret }: { secret: string }) {
  return (
    <div role="status">
      <p>
        <strong>Copy the signing secret now.</strong> It won&apos;t be shown again. The other system needs it to check that what it gets came from here.
      </p>
      <CopyText label="Signing secret" text={secret} button="Copy the secret" rows={2} />
    </div>
  );
}

export function AddWebhook({ formId }: { formId: string }) {
  const [made, setMade] = useState<SecretResult>({});
  const [pending, start] = useTransition();
  return (
    <>
      {made.secret && <Secret secret={made.secret} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const form = e.currentTarget;
          const data = new FormData(form);
          start(async () => {
            const result = (await reach(() => addWebhook(formId, data))) as SecretResult;
            setMade(result);
            if (result.secret) form.reset();
          });
        }}
      >
        <WebhookFields id="new" />
        <p>
          <button type="submit" className="primary" disabled={pending}>
            Add webhook
          </button>
        </p>
        {made.error && (
          <p className="form-error" role="alert">
            {made.error}
          </p>
        )}
      </form>
    </>
  );
}

export function NewSecret({ id }: { id: string }) {
  const [made, setMade] = useState<SecretResult>({});
  const [pending, start] = useTransition();
  return (
    <>
      <button type="button" disabled={pending} onClick={() => window.confirm("Make a new secret? The old one stops being used straight away.") && start(async () => setMade((await reach(() => newWebhookSecret(id))) as SecretResult))}>
        New secret
      </button>
      {made.secret && <Secret secret={made.secret} />}
      {made.error && (
        <p className="form-error" role="alert">
          {made.error}
        </p>
      )}
    </>
  );
}

/** Sends a test, or something again, and says how it went beside the button. */
export function SendNow({ what, id, children, label }: { what: "test" | "again"; id: string; children: string; label?: string }) {
  const [said, setSaid] = useState<{ said?: string; error?: string }>({});
  const [pending, start] = useTransition();
  return (
    <>
      <button
        type="button"
        aria-label={label}
        disabled={pending}
        onClick={() => {
          setSaid({});
          start(async () => setSaid((await reach(() => (what === "test" ? testWebhook(id) : redeliver(id)))) ?? {}));
        }}
      >
        {pending ? "Sending…" : children}
      </button>{" "}
      <span role="status">{said.said}</span>
      {said.error && (
        <span className="form-error" role="alert">
          {said.error}
        </span>
      )}
    </>
  );
}
