import type { DraftView } from "@platform/team/server";
import type { Metadata } from "next";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { Rich } from "@/components/rich";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { approve, reject, remove, stop } from "../actions";
import { STATUS } from "../status";

export const metadata: Metadata = { title: "Assistant" };

export default async function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const session = await requireSession();
  const { runId: id } = await params;
  const [run, tz] = await Promise.all([orNotFound(team().assistant.run(session, id)), timeZone()]);
  const going = run.status === "waiting" || run.status === "running";
  return (
    <div className="page page--narrow">
      <p className="crumb">
        <Link href="/assistant" data-hotkey="u">
          Assistant
        </Link>
      </p>
      <h1 className="asked">{run.question}</h1>
      <div role="status">
        {going && <p className="note">{STATUS[run.status]}… You can leave this page. The answer will be here.</p>}
        {run.status === "stopped" && <p className="note">You stopped this.</p>}
        {run.problem && <p className="flash flash--error">{run.problem}</p>}
        {run.answer && <Rich text={run.answer} base={1} plainLinks />}
      </div>
      {going && <ActionButton action={stop.bind(null, id)}>Stop</ActionButton>}
      {!going && run.drafts.length > 0 && (
        <section aria-labelledby="drafts-h">
          <h2 id="drafts-h">Drafts</h2>
          <p className="note">None of this happens unless you approve it. Read each one first.</p>
          <ol className="drafts">
            {run.drafts.map((d) => (
              <Draft key={d.id} d={d} tz={tz} />
            ))}
          </ol>
        </section>
      )}
      <section aria-labelledby="sent-h">
        <h2 id="sent-h">What was sent</h2>
        {run.sent.length === 0 ? (
          <p className="note">Nothing was sent to a provider.</p>
        ) : (
          <details className="sent">
            <summary>
              Everything sent to {run.sentTo} ({run.sent.length} {run.sent.length === 1 ? "part" : "parts"})
            </summary>
            <ol>
              {run.sent.map((x, i) => (
                <li key={i}>
                  <h3>{x.what}</h3>
                  <pre tabIndex={0}>{x.text}</pre>
                </li>
              ))}
            </ol>
          </details>
        )}
        <p className="note">
          Asked {fullDate(run.createdAt, tz)}. Only you can see this page.{" "}
          {!going && (
            <ActionButton action={remove.bind(null, id)} className="quiet danger" confirm="Delete this question, its answer and any drafts you haven't approved?">
              Delete
            </ActionButton>
          )}
        </p>
      </section>
    </div>
  );
}

function Draft({ d, tz }: { d: DraftView; tz: string }) {
  return (
    <li className="draft" aria-label={d.what}>
      <h3>
        {d.what}
        {d.about && (
          <>
            : <Link href={d.about.href}>{d.about.title}</Link>
          </>
        )}
      </h3>
      <dl className="facts">
        {d.lines.map((l) => (
          <div key={l.label}>
            <dt>{l.label}</dt>
            <dd>
              {l.was !== undefined && (
                <>
                  <span className="sr-only">Was: </span>
                  <del>{l.was}</del> <span className="sr-only">Will be: </span>
                </>
              )}
              <span className="draft__text">{l.text}</span>
            </dd>
          </div>
        ))}
        <div>
          <dt>Seen by</dt>
          <dd>{d.seenBy}</dd>
        </div>
      </dl>
      {d.status === "pending" && (
        <div className="inline">
          <ActionButton action={approve.bind(null, d.id)} className="button--primary" aria-label={`Approve: ${d.what}`}>
            Approve
          </ActionButton>
          <ActionButton action={reject.bind(null, d.id)} aria-label={`Reject: ${d.what}`}>
            Reject
          </ActionButton>
        </div>
      )}
      {d.status === "approving" && <p className="is-late">This was interrupted while it was being done. Check whether it happened: it won&apos;t be tried again.</p>}
      {d.status === "approved" && (
        <p className="note">
          Done. You approved it {fullDate(d.decidedAt!, tz)}. {d.made && <Link href={d.made.href}>Open it</Link>}
        </p>
      )}
      {d.status === "rejected" && <p className="note">You rejected this. Nothing was done.</p>}
    </li>
  );
}
