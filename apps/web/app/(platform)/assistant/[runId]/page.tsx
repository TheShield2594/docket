import { kindLabel } from "@platform/team/model";
import type { DraftField, DraftView, RunView } from "@platform/team/server";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { Rich } from "@/components/rich";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { approve, ask, change, reject, remove, stop } from "../actions";
import { STATUS } from "../status";

export const metadata: Metadata = { title: "Assistant" };

export default async function RunPage({ params }: { params: Promise<{ runId: string }> }) {
  const session = await requireSession();
  const { runId: id } = await params;
  const [turns, tz] = await Promise.all([orNotFound(team().assistant.thread(session, id)), timeZone()]);
  const last = turns.at(-1)!;
  return (
    <div className="page page--narrow">
      <p className="crumb">
        <Link href="/assistant" data-hotkey="u">
          Assistant
        </Link>
      </p>
      {turns.map((run, i) => (
        <Turn key={run.id} run={run} first={i === 0} tz={tz} />
      ))}
      {!isGoing(last) && (
        <ActionForm action={ask} className="fields follow-up" key={last.id}>
          <input type="hidden" name="follows" value={last.id} />
          <label>
            Follow up
            <textarea name="question" rows={2} required maxLength={10_000} />
          </label>
          <button>Ask</button>
        </ActionForm>
      )}
      <p className="note">
        Only you can see this page. What you&apos;ve asked and been told here goes along with a follow-up.{" "}
        {!turns.some(isGoing) && (
          <ActionButton action={remove.bind(null, id)} className="quiet danger" confirm={`Delete ${turns.length > 1 ? "these questions, their answers" : "this question, its answer"} and any drafts you haven't approved?`}>
            Delete
          </ActionButton>
        )}
      </p>
    </div>
  );
}

const isGoing = (run: RunView) => run.status === "waiting" || run.status === "running";

/** One question, its answer, what that's from, and what it drafted. */
async function Turn({ run, first, tz }: { run: RunView; first: boolean; tz: string }) {
  const clock = await hourClock();
  const going = isGoing(run);
  const Heading = first ? "h1" : "h2";
  const chosen = run.drafts.filter((d) => d.variant && d.status === "pending").length > 1;
  return (
    <article className="turn" aria-labelledby={`asked-${run.id}`}>
      <Heading className="asked" id={`asked-${run.id}`}>
        {run.question}
      </Heading>
      {first && run.about && (
        <p className="note">
          About <Link href={run.about.href}>{run.about.title}</Link>
        </p>
      )}
      <div role="status">
        {going && <p className="note">{STATUS[run.status]}… You can leave this page. The answer will be here.</p>}
        {run.status === "stopped" && <p className="note">You stopped this.</p>}
        {run.problem && <p className="flash flash--error">{run.problem}</p>}
        {run.answer && <Rich text={run.answer} base={1} plainLinks />}
      </div>
      {going && <ActionButton action={stop.bind(null, run.id)}>Stop</ActionButton>}
      {!going && run.drafts.length > 0 && (
        <section aria-label="Drafts">
          <h3>Drafts</h3>
          <p className="note">None of this happens unless you approve it. Read each one first.{chosen && " Approving one version rejects the others."}</p>
          <ol className="drafts">
            {run.drafts.map((d) => (
              <Draft key={d.id} d={d} tz={tz} />
            ))}
          </ol>
        </section>
      )}
      {run.used.length > 0 && (
        <details className="sent">
          <summary>
            Used {run.used.length} {run.used.length === 1 ? "item" : "items"}
          </summary>
          <ul className="linked">
            {run.used.map((u) => (
              <li key={`${u.kind}:${u.id}`}>
                <Link href={u.href}>
                  <span className="kind">{kindLabel(u.kind)}</span>
                  <span>{u.title}</span>
                  {!u.cited && <span className="linked__detail">read, not mentioned</span>}
                </Link>
              </li>
            ))}
          </ul>
        </details>
      )}
      {run.sent.length > 0 && (
        <details className="sent">
          <summary>
            Everything sent to {run.sentTo} ({run.sent.length} {run.sent.length === 1 ? "part" : "parts"})
          </summary>
          <ol>
            {run.sent.map((x, i) => (
              <li key={i}>
                <h4>{x.what}</h4>
                <pre tabIndex={0}>{x.text}</pre>
              </li>
            ))}
          </ol>
        </details>
      )}
      {!going && (
        <p className="note">
          Asked {fullDate(run.createdAt, tz, clock)}.{run.sent.length === 0 && " Nothing was sent to a provider."}
        </p>
      )}
    </article>
  );
}

function Field({ label, f }: { label: string; f: DraftField }) {
  const shared = { name: f.name, defaultValue: f.value };
  return (
    <label>
      {label}
      {f.type === "select" ? (
        <select {...shared}>
          {f.options!.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      ) : f.type === "long" ? (
        <textarea {...shared} rows={Math.min(12, Math.max(3, f.value.split("\n").length + 1))} />
      ) : (
        <input {...shared} type={{ line: "text", date: "date", datetime: "datetime-local" }[f.type]} autoComplete="off" />
      )}
    </label>
  );
}

async function Draft({ d, tz }: { d: DraftView; tz: string }) {
  const clock = await hourClock();
  return (
    <li className="draft" aria-label={d.variant ? `${d.what}: ${d.variant}` : d.what}>
      <h4>
        {d.variant && <span className="kind">{d.variant}</span>} {d.what}
        {d.about && (
          <>
            : <Link href={d.about.href}>{d.about.title}</Link>
          </>
        )}
      </h4>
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
      {d.status === "pending" && d.lines.some((l) => l.field) && (
        // Closes once what it says has changed.
        <details className="edit" key={JSON.stringify(d.lines)}>
          <summary>Change it first</summary>
          <ActionForm action={change.bind(null, d.id)} className="fields">
            {d.lines.map((l) => l.field && <Field key={l.field.name} label={l.label} f={l.field} />)}
            <button>Save the draft</button>
          </ActionForm>
        </details>
      )}
      {d.status === "pending" && (
        <div className="inline">
          <ActionButton action={approve.bind(null, d.id)} className="button--primary" aria-label={`Approve: ${d.what}${d.variant ? `, ${d.variant}` : ""}`}>
            Approve
          </ActionButton>
          <ActionButton action={reject.bind(null, d.id)} aria-label={`Reject: ${d.what}${d.variant ? `, ${d.variant}` : ""}`}>
            Reject
          </ActionButton>
        </div>
      )}
      {d.status === "approving" && <p className="is-late">This was interrupted while it was being done. Check whether it happened: it won&apos;t be tried again.</p>}
      {d.status === "approved" && (
        <p className="note">
          Done. You approved it {fullDate(d.decidedAt!, tz, clock)}. {d.made && <Link href={d.made.href}>Open it</Link>}
        </p>
      )}
      {d.status === "rejected" && <p className="note">{d.variant ? "Not used. Nothing was done." : "You rejected this. Nothing was done."}</p>}
    </li>
  );
}
