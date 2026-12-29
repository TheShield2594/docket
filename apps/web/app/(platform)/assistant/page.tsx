import type { PromptView } from "@platform/team/server";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { brief } from "@/lib/dates";
import { requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { Flash } from "../flash";
import { ask, removePrompt, savePrompt } from "./actions";
import { Connect, Connected } from "./connect";
import { STATUS } from "./status";

export const metadata: Metadata = { title: "Assistant" };

export default async function AssistantPage({ searchParams }: { searchParams: Promise<{ untold?: string; prompt?: string }> }) {
  const session = await requireSession();
  const { untold, prompt } = await searchParams;
  const [status, runs, prompts, tz] = await Promise.all([team().assistant.status(session), team().assistant.runs(session), team().assistant.prompts(session), timeZone()]);
  const clock = await hourClock();
  const chosen = prompts.find((p) => p.id === prompt);
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const isAdmin = role === "admin";
  return (
    <div className="page page--narrow">
      <header className="bar">
        <h1>Assistant</h1>
        <nav className="push inline" aria-label="Assistant">
          {status.enabled && status.perPerson && <Link href="/assistant/own">Your provider</Link>}
          {isAdmin && <Link href="/assistant/settings">Settings</Link>}
        </nav>
      </header>
      <Flash error={untold && "Disconnected here, but OpenAI couldn't be told. Disconnect Docket in ChatGPT's settings too."} />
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
              <textarea name="question" rows={4} required maxLength={10_000} defaultValue={chosen?.text} autoFocus={!!chosen} key={chosen?.id} />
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
      {status.enabled && (
        <section aria-labelledby="prompts-h">
          <h2 id="prompts-h">Saved prompts</h2>
          {prompts.length > 0 && (
            <ul className="rows">
              {prompts.map((p) => (
                <li key={p.id} className="row row--prompt">
                  <Link href={`/assistant?prompt=${p.id}`} className="row__main">
                    <span className="row__line">{p.name}</span>
                    <span className="row__sub">
                      {p.shared ? "Everyone" : "Only you"} · {p.text.slice(0, 160)}
                    </span>
                  </Link>
                  {p.mine && (
                    <details className="edit" key={`${p.name}${p.text}${p.shared}`}>
                      <summary aria-label={`Change ${p.name}`}>Change</summary>
                      <ActionForm action={savePrompt.bind(null, p.id)} className="fields">
                        <PromptFields p={p} canShare={role !== "viewer"} />
                        <div className="inline">
                          <button>Save</button>
                          <ActionButton action={removePrompt.bind(null, p.id)} className="quiet danger" confirm={`Delete the prompt “${p.name}”?`}>
                            Delete
                          </ActionButton>
                        </div>
                      </ActionForm>
                    </details>
                  )}
                </li>
              ))}
            </ul>
          )}
          <details className="edit">
            <summary>Save a prompt</summary>
            <ActionForm action={savePrompt.bind(null, undefined)} reset className="fields">
              <PromptFields canShare={role !== "viewer"} />
              <button>Save</button>
            </ActionForm>
          </details>
          <p className="note">For questions worth asking again. They&apos;re in search and commands (⌘K) too.</p>
        </section>
      )}
      {runs.length > 0 && (
        <section aria-labelledby="runs-h">
          <h2 id="runs-h">Your questions</h2>
          <ul className="rows">
            {runs.map((r) => (
              <li key={r.id} className="row">
                <Link href={`/assistant/${r.id}`} className="row__main">
                  <span className="row__line">{r.question.slice(0, 160)}</span>
                  <span className="row__sub">
                    {STATUS[r.status]} · {brief(r.createdAt, tz, clock)}
                    {r.count > 1 && ` · ${r.count} questions`}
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

function PromptFields({ p, canShare }: { p?: PromptView; canShare: boolean }) {
  return (
    <>
      <label>
        Name
        <input name="name" required maxLength={80} defaultValue={p?.name} autoComplete="off" />
      </label>
      <label>
        What to ask
        <textarea name="text" rows={3} required maxLength={10_000} defaultValue={p?.text} />
      </label>
      {canShare && (
        <label className="check">
          <input type="checkbox" name="shared" defaultChecked={p?.shared} /> For everyone in the workspace
        </label>
      )}
    </>
  );
}
