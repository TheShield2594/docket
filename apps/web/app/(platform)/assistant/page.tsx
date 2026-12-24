import type { Metadata } from "next";
import { ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { brief } from "@/lib/dates";
import { requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Flash } from "../flash";
import { ask } from "./actions";
import { Connect, Connected } from "./connect";
import { STATUS } from "./status";

export const metadata: Metadata = { title: "Assistant" };

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ untold?: string }> }) {
  const session = await requireSession();
  const [status, runs, tz] = await Promise.all([team().assistant.status(session), team().assistant.runs(session), timeZone()]);
  const isAdmin = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "admin";
  return (
    <div className="page page--narrow">
      <header className="bar">
        <h1>Assistant</h1>
        <nav className="push inline" aria-label="Assistant">
          {status.enabled && status.perPerson && <Link href="/assistant/own">Your provider</Link>}
          {isAdmin && <Link href="/assistant/settings">Settings</Link>}
        </nav>
      </header>
      <Flash error={(await searchParams).untold && "Disconnected here, but OpenAI couldn't be told. Disconnect Docket in ChatGPT's settings too."} />
      {status.enabled && !status.chosen ? (
        <p>
          Everyone here uses the assistant with their own key or plan. <Link href="/assistant/own">Choose your provider</Link> to start.
        </p>
      ) : status.enabled && status.connect ? (
        <Connect email={status.account?.email} />
      ) : status.enabled ? (
        <>
          <ActionForm action={ask} className="fields">
            <label>
              Ask about anything here, or ask for something to be drafted
              <textarea name="question" rows={4} required maxLength={10_000} />
            </label>
            <button className="button--primary">Ask</button>
          </ActionForm>
          <p className="note">
            Your question, and whatever the assistant looks up to answer it, is sent to {status.sentTo}. It sees only what you can see{status.excluded.length > 0 && `, but never ${status.excluded.join(" or ")}`}. It can&apos;t change or send anything unless you approve it.
          </p>
        </>
      ) : (
        <p>
          The assistant is off, so nothing is sent to any AI provider. {isAdmin ? <Link href="/assistant/settings">Choose a provider and turn it on</Link> : "An admin can turn it on."}
        </p>
      )}
      {status.account?.connected && <Connected email={status.account.email} />}
      {runs.length > 0 && (
        <section aria-labelledby="runs-h">
          <h2 id="runs-h">Your questions</h2>
          <ul className="rows">
            {runs.map((r) => (
              <li key={r.id} className="row">
                <Link href={`/assistant/${r.id}`} className="row__main">
                  <span className="row__line">{r.question.slice(0, 160)}</span>
                  <span className="row__sub">
                    {STATUS[r.status]} · {brief(r.createdAt, tz)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <p className="note">Only you can see these. They&apos;re deleted after 30 days.</p>
        </section>
      )}
    </div>
  );
}
