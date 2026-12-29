import type { RedactionPlan } from "@platform/docket/server";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, inbox } from "@/lib/platform";
import { redact } from "../../actions";
import "../../inbox.css";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Redact answers" };

type Props = { params: Promise<{ responseId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

const named = (f: RedactionPlan["fields"][number]) => (f.group ? `${f.group}: ${f.label}` : f.label);
const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** Two steps: choose what goes, then see exactly what that takes out before it happens. */
export default async function RedactPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { responseId: id } = await params;
  const query = await searchParams;
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "admin") notFound();
  const d = await orNotFound(inbox().get(session, id));
  const held = await inbox().redactionPlan(session, id, { fields: "all", notes: true });
  const back = `/docket/responses/${id}`;

  const all = query.all === "1";
  const notes = query.notes === "1";
  // Only what's still there: the address can be old, or typed.
  const every = [...held.fields.map((f) => f.id), ...held.inGroups.map((f) => f.id)];
  const asked = [query.field ?? []].flat().filter((f) => every.includes(f));
  const checking = query.step === "check" && (all || notes || asked.length > 0);
  const plan = checking ? await inbox().redactionPlan(session, id, { fields: all ? "all" : asked, notes }) : null;
  const nothing = !held.fields.length && !held.files.length && !held.notes;

  return (
    <div className="rd rd-redact">
      <p className="note">
        <Link href="/docket/responses">Responses</Link> / <Link href={back}>{d.reference}</Link> /
      </p>
      <h1>Redact answers</h1>

      {plan ? (
        <form action={redact.bind(null, id)} className="panel">
          <h2>This will be gone for good</h2>
          {plan.fields.length > 0 && (
            <>
              <h3>{count(plan.fields.length, "answer")}</h3>
              <ul>
                {plan.fields.map((f) => (
                  <li key={f.id}>
                    {named(f)}
                    {f.because && <span className="note"> (worked out from an answer you chose)</span>}
                  </li>
                ))}
              </ul>
            </>
          )}
          {plan.files.length > 0 && (
            <>
              <h3>{count(plan.files.length, "file")}</h3>
              <ul>
                {plan.files.map((f) => (
                  <li key={f.id}>{f.name}</li>
                ))}
              </ul>
            </>
          )}
          {plan.notes > 0 && (
            <>
              <h3>{count(plan.notes, "note")}</h3>
              <p>The text of {plan.notes === 1 ? "the note" : "every note"} is replaced with “[redacted]”. Who wrote it and when stay.</p>
            </>
          )}
          {!plan.fields.length && !plan.files.length && !plan.notes && <p>There’s nothing there to redact.</p>}
          <h3>This stays</h3>
          <p>
            The response itself, its stage, decision and assignee, and the activity log. That includes any reason given for a decision{d.response.outcomeReason ? <>, which now says: “{d.response.outcomeReason}”</> : ""}.
          </p>
          <p>Copies made before now aren’t changed: exports, emails already sent, tasks made from this response, and backups.</p>
          {all && <input type="hidden" name="all" value="1" />}
          {!all && asked.map((f) => <input key={f} type="hidden" name="field" value={f} />)}
          {notes && <input type="hidden" name="notes" value="1" />}
          <p>
            <label>
              <input type="checkbox" name="confirm" value="yes" required /> Yes, redact this. It can’t be undone.
            </label>
          </p>
          <p className="inline">
            <button type="submit" className="danger">
              Redact
            </button>
            <Link href={`${back}/redact`}>Choose again</Link>
          </p>
        </form>
      ) : nothing ? (
        <p className="panel">There’s nothing left to redact. <Link href={back}>Back to the response</Link></p>
      ) : (
        <form method="get" className="panel">
          <input type="hidden" name="step" value="check" />
          <p>Choose what to take out for good. You’ll see exactly what goes before anything is changed.</p>
          {query.step === "check" && <p role="alert">Choose at least one thing.</p>}
          {(held.fields.length > 0 || held.files.length > 0) && (
            <fieldset>
              <legend>Answers</legend>
              <label className="rd-choice">
                <input type="checkbox" name="all" value="1" /> <strong>Every answer and file</strong>
              </label>
              {held.fields.map((f) => (
                <div key={f.id}>
                  <label className="rd-choice">
                    <input type="checkbox" name="field" value={f.id} /> {f.label}
                    {held.inGroups.some((c) => c.groupId === f.id) && <span className="note"> (every row)</span>}
                  </label>
                  {held.inGroups
                    .filter((c) => c.groupId === f.id)
                    .map((c) => (
                      <label key={c.id} className="rd-choice rd-choice--in">
                        <input type="checkbox" name="field" value={c.id} /> {c.label}
                      </label>
                    ))}
                </div>
              ))}
            </fieldset>
          )}
          {held.notes > 0 && (
            <fieldset>
              <legend>Notes</legend>
              <label className="rd-choice">
                <input type="checkbox" name="notes" value="1" /> The text of {held.notes === 1 ? "the note" : `all ${held.notes} notes`}
              </label>
            </fieldset>
          )}
          <p className="inline">
            <button type="submit">Check what will go</button>
            <Link href={back}>Cancel</Link>
          </p>
        </form>
      )}
    </div>
  );
}
