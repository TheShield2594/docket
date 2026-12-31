import { responseReference } from "@platform/docket/server";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton, ActionForm } from "@/components/forms";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, formsService, webhooks } from "@/lib/platform";
import { hourClock } from "@/lib/time";
import { dateTime } from "../../../responses/labels";
import { changeWebhook, removeWebhook, turnWebhook } from "./actions";
import { AddWebhook, NewSecret, SendNow, WebhookFields } from "./parts";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Webhooks" };

const STATE = { queued: "Waiting", sending: "Being sent", sent: "Sent", failed: "Failed", dropped: "Not sent: the response was deleted" } as const;

/** Where a form's own webhooks are set up, and what was sent to them. */
export default async function WebhooksPage({ params }: { params: Promise<{ formId: string }> }) {
  const session = await requireSession();
  const { formId } = await params;
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "viewer") notFound();
  const form = await orNotFound(formsService().get(session, formId));
  const [hooks, sent, clock] = await Promise.all([webhooks().list(session, formId), webhooks().deliveries(session, formId), hourClock()]);
  const tz = form.draft.settings.timezone;
  const host = new Map(hooks.map((h) => [h.id, new URL(h.url).host]));

  return (
    <div className="wide">
      <p className="note">
        <Link href="/docket">Forms</Link> / <Link href={`/docket/forms/${formId}`}>{form.draft.title}</Link> /
      </p>
      <h1>Webhooks</h1>
      <p>
        A webhook tells another system you run when something happens to a response. <strong>What it sends includes the answers</strong>, so only use addresses you trust.
      </p>

      {hooks.map((h) => (
        <section key={h.id} className="panel" aria-labelledby={`h-${h.id}`}>
          <h2 id={`h-${h.id}`} style={{ overflowWrap: "anywhere" }}>
            {h.url}
          </h2>
          {h.disabledAt ? (
            <p role="alert">
              Turned off on {dateTime(h.disabledAt, tz, clock)}, as nothing had got through for a day. {h.disabledReason} What was waiting is sent once you turn it on again.
            </p>
          ) : (
            <p>
              {h.enabled ? "On." : "Off. Nothing that happens while it's off is sent later."} {h.lastSentAt && <>Last got through on {dateTime(h.lastSentAt, tz, clock)}.</>}
            </p>
          )}
          <div className="inline">
            <ActionButton action={turnWebhook.bind(null, h.id, !h.enabled)}>{h.enabled ? "Turn off" : "Turn on"}</ActionButton>
            <SendNow what="test" id={h.id}>
              Send a test
            </SendNow>
          </div>
          <details>
            <summary>Change it</summary>
            <ActionForm action={changeWebhook.bind(null, h.id)}>
              <WebhookFields id={h.id} url={h.url} events={h.events} />
              <p>
                <button type="submit">Save</button>
              </p>
            </ActionForm>
            <div className="inline">
              <NewSecret id={h.id} />
              <ActionButton className="danger" action={removeWebhook.bind(null, h.id)} confirm="Remove this webhook and the record of what it was sent?">
                Remove
              </ActionButton>
            </div>
          </details>
        </section>
      ))}

      <section className="panel" aria-labelledby="add-h">
        <h2 id="add-h">Add a webhook</h2>
        <AddWebhook formId={formId} />
      </section>

      <section aria-labelledby="log-h">
        <h2 id="log-h">What was sent</h2>
        {sent.length === 0 ? (
          <p className="note">Nothing yet.</p>
        ) : (
          <div style={{ overflowX: "auto" }}>
            <table>
              <caption className="note">The last {sent.length}, kept for 30 days</caption>
              <thead>
                <tr>
                  <th scope="col">When</th>
                  <th scope="col">What</th>
                  <th scope="col">Response</th>
                  <th scope="col">To</th>
                  <th scope="col">Tries</th>
                  <th scope="col">Now</th>
                </tr>
              </thead>
              <tbody>
                {sent.map((d) => (
                  <tr key={d.id}>
                    <td>{dateTime(d.createdAt, tz, clock)}</td>
                    <td className="tag">{d.event}</td>
                    <td className="tag">{d.responseId ? d.kept && d.event !== "response.deleted" ? <Link href={`/docket/responses/${d.responseId}`}>{responseReference(d.responseId)}</Link> : responseReference(d.responseId) : ""}</td>
                    <td>{host.get(d.webhookId)}</td>
                    <td>
                      {d.attempts.length > 0 && (
                        <ol>
                          {d.attempts.map((a, i) => (
                            <li key={i}>
                              {dateTime(new Date(a.at), tz, clock)}: {a.error ?? `answered ${a.status}`} ({a.ms} ms)
                            </li>
                          ))}
                        </ol>
                      )}
                    </td>
                    <td>
                      {STATE[d.state]}
                      {d.state === "queued" && d.attempts.length > 0 && <>. Next try {dateTime(d.nextAttemptAt, tz, clock)}</>}
                      {d.kept && (d.state === "sent" || d.state === "failed") && (
                        <div>
                          <SendNow what="again" id={d.id} label={`Send ${d.event}${d.responseId ? ` for ${responseReference(d.responseId)}` : ""} again`}>
                            Send again
                          </SendNow>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
