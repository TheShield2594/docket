import { evaluateForm, peopleOf } from "@platform/docket/engine";
import { preparePublished, type ResponseDetail } from "@platform/docket/server";
import { AnswerList, todayIn } from "@platform/docket/ui/renderer";
import type { Metadata } from "next";
import Link from "next/link";
import { Flash } from "@/app/(platform)/flash";
import { orNotFound, requireSession } from "@/lib/guard";
import { Linked } from "@/components/record";
import { auth, docketMail, inbox, team } from "@/lib/platform";
import { addNote, assign, assignToMe, close, decide, editNote, removeResponse, reopen, setStatus, undoDecision } from "../actions";
import { Invite } from "./invite";
import { hourClock } from "@/lib/time";
import { dateTime, humanise, standing } from "../labels";
import "@platform/docket/ui/renderer.css";
import "../inbox.css";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ responseId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const session = await requireSession();
  const d = await orNotFound(inbox().get(session, (await params).responseId));
  return { title: `${d.reference} · ${d.form.title}` };
}

const PROGRESS = { waiting: "Not yet asked", invited: "Has a link", started: "Has started", submitted: "Sent" } as const;

const bytes = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${Math.round(n / 1024)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

/** One line of the activity log, in words. */
function describe(a: ResponseDetail["activity"][number], names: (id: string | null) => string, question: (id: string) => string, person: (role: string) => string): string {
  const d = a.detail as Record<string, string | null | undefined>;
  switch (a.type) {
    case "submitted":
      return "Submitted";
    case "part_submitted":
      return "Sent their part";
    case "part_invited":
      return `Made a link for ${person(d.role ?? "")}`;
    case "respondent_edited": {
      const { fieldIds, revision } = a.detail as { fieldIds: string[]; revision: number };
      return `Changed ${fieldIds.map(question).join(", ")} (revision ${revision})`;
    }
    case "status_changed":
      return `Moved from ${humanise(d.from ?? "")} to ${humanise(d.to ?? "")}`;
    case "outcome_recorded":
      return `Decided: ${humanise(d.outcome ?? "")}${d.reason ? `. Reason: ${d.reason}` : ""}`;
    case "outcome_undone":
      return `Undid the decision (${humanise(d.outcome ?? "")})`;
    case "assigned":
      return d.to ? `Assigned to ${names(d.to)}` : "Unassigned";
    case "closed":
      return "Closed";
    case "reopened":
      return "Reopened";
    case "note_added":
      return "Added a note";
    case "exported":
      return `Downloaded it in an export (${String(d.format ?? "").toUpperCase()})`;
    case "redacted": {
      const { fieldIds, notes } = a.detail as { fieldIds: string[]; notes?: boolean };
      return `Redacted ${[...fieldIds.map(question), ...(notes ? ["the notes"] : [])].join(", ")}`;
    }
    case "over_limit":
      return "Arrived after the plan's limit was reached. It was saved and shown as normal.";
    default:
      return humanise(a.type);
  }
}

export default async function ResponsePage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { responseId: id } = await params;
  const { notice, error } = await searchParams;
  const d = await orNotFound(inbox().get(session, id));
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const r = d.response;
  const linked = await team().linked(session, { kind: "response", id });
  const tz = d.form.definition.settings.timezone;
  const clock = await hourClock();
  const wf = d.form.workflow;

  const prepared = preparePublished(d.form.id, r.formVersion, d.form.definition);
  const state = evaluateForm(prepared, r.data, { today: todayIn(tz, r.submittedAt!), redacted: r.redactedFields });
  const question = (fid: string) => {
    const field = prepared.index.fields.get(fid)?.field;
    return (field && "label" in field && field.label && state.render(field.label).trim()) || fid;
  };
  const person = (role: string) => peopleOf(d.form.definition).find((p) => p.id === role)?.label ?? role;
  const names = (uid: string | null) => (uid && auth().nameOf(session.workspaceId, uid)) || "a former member";
  const s = standing({ status: r.status!, firstStage: wf.statuses[0] ?? null, outcome: r.outcome, closed: r.closedAt !== null });
  const closed = r.closedAt !== null;
  const edited = d.activity.filter((a) => a.type === "respondent_edited").at(-1);
  const stages = wf.statuses.includes(r.status!) ? wf.statuses : [r.status!, ...wf.statuses];
  const keepDays = d.form.definition.settings.retention.deleteAfterDays;

  return (
    <div className="rd">
      <p className="note">
        <Link href="/docket/responses">Responses</Link> / <Link href={`/docket/responses?form=${d.form.id}`}>{d.form.title}</Link> /
      </p>
      <h1>
        Response <span className="rd-ref">{d.reference}</span>
      </h1>
      <div className="meta">
        <span className="ib-standing">
          <span className={`ib-shape ib-shape--${s.shape}`} aria-hidden="true" />
          {s.text}
        </span>
        <span>Submitted {dateTime(r.submittedAt!, tz, clock)}</span>
        <span>Version {r.formVersion} of the form</span>
        {edited && (
          <span>
            Revision {r.revision} · edited by the respondent on {dateTime(edited.at, tz, clock)} · <Link href={`/docket/responses/${id}/revisions`}>What changed</Link>
          </span>
        )}
        {r.overLimit && <span className="ib-tag">arrived over the plan limit</span>}
      </div>
      <Flash notice={notice} error={error} />

      <div className="cols">
        <div className="rd-main">
          <section className="panel rd-answers" aria-labelledby="answers-h">
            <h2 id="answers-h">Answers</h2>
            <AnswerList prepared={prepared} state={state} team={{ prefilled: r.prefilledFields, redacted: r.redactedFields }} />
          </section>

          {d.files.length > 0 && (
            <section className="panel" aria-labelledby="files-h">
              <h2 id="files-h">Files</h2>
              <ul className="rd-files">
                {d.files.map((f) => (
                  <li key={f.id}>
                    <a href={`/api/docket/files/${f.id}`} download>
                      {f.name}
                    </a>{" "}
                    <span className="tag">
                      {bytes(f.size)} · {f.mimeType}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          )}

          <section className="panel" aria-labelledby="notes-h" id="notes">
            <h2 id="notes-h">Notes</h2>
            {d.notes.length === 0 ? (
              <p className="note">No notes yet.</p>
            ) : (
              <ol className="rd-notes">
                {d.notes.map((n) => (
                  <li key={n.id}>
                    <p className="rd-note__by">
                      <strong>{n.authorName}</strong> · {dateTime(n.createdAt, tz, clock)}
                      {n.editedAt && <span className="note"> · edited</span>}
                    </p>
                    <p className="rd-note__body">{n.body}</p>
                    {canEdit && n.authorId === session.user.id && (
                      <details className="rd-note__edit">
                        <summary>Change this note</summary>
                        <form action={editNote.bind(null, id, n.id)}>
                          <label className="sr-only" htmlFor={`edit-${n.id}`}>
                            Note
                          </label>
                          <textarea id={`edit-${n.id}`} name="body" rows={3} defaultValue={n.body} required maxLength={10000} />
                          <button type="submit">Save note</button>
                        </form>
                      </details>
                    )}
                  </li>
                ))}
              </ol>
            )}
            {canEdit && (
              <form action={addNote.bind(null, id)} className="rd-note-form">
                <label htmlFor="note-body">Add a note</label>
                <textarea id="note-body" name="body" rows={3} required maxLength={10000} />
                <p className="note rd-private">
                  <span aria-hidden="true">🔒 </span>Only people in this workspace see notes. The respondent never does.
                </p>
                <button type="submit">Add note</button>
              </form>
            )}
          </section>

          <section className="panel" aria-labelledby="activity-h">
            <h2 id="activity-h">Activity</h2>
            <ol className="rd-activity">
              {d.activity.map((a) => (
                <li key={a.id}>
                  <time dateTime={a.at.toISOString()}>{dateTime(a.at, tz, clock)}</time>
                  <span>
                    {a.actorType === "user" ? <strong>{a.actorName}</strong> : a.actorType === "respondent" ? <strong>{d.people.find((p) => p.id === a.actorId)?.label ?? "Respondent"}</strong> : <strong>System</strong>}{" "}
                    {describe(a, names, question, person)}
                  </span>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <aside className="rd-case" aria-label="Case">
          <div className="panel">
            <Linked items={linked}>
              {canEdit && (
                <Link href={`/tasks/new?from=response:${id}`} className="button">
                  Make a task
                </Link>
              )}
            </Linked>
          </div>
          {d.people.length > 0 && (
            <section className="panel" aria-labelledby="people-h">
              <h2 id="people-h">Who fills it in</h2>
              <ol className="rd-people">
                {d.people.map((p) => (
                  <li key={p.id}>
                    <strong>{p.label}</strong> <span className="ib-tag">{PROGRESS[p.state]}</span>
                    <br />
                    <span className="note">
                      {p.since ? dateTime(new Date(p.since), tz, clock) : "Once the one before has sent theirs"}
                      {p.email && ` · ${p.email}`}
                      {p.expiresAt && ` · link ${p.expiresAt < new Date() ? "ran out" : "works until"} ${dateTime(p.expiresAt, tz, clock)}`}
                    </span>
                  </li>
                ))}
              </ol>
              {canEdit && !closed && !r.outcome && !r.redactedFields.length && d.people.some((p) => p.next) && <Invite id={id} label={d.people.find((p) => p.next)!.label} canEmail={docketMail() !== null} />}
            </section>
          )}
          <section className="panel" aria-labelledby="stage-h">
            <h2 id="stage-h">Stage</h2>
            {canEdit && !closed && !r.outcome ? (
              <form action={setStatus.bind(null, id)} className="inline">
                <label htmlFor="status" className="sr-only">
                  Stage
                </label>
                <select key={r.status} id="status" name="status" defaultValue={r.status!}>
                  {stages.map((st) => (
                    <option key={st} value={st}>
                      {humanise(st)}
                    </option>
                  ))}
                </select>
                <button type="submit">Move</button>
              </form>
            ) : (
              <p>{humanise(r.status!)}</p>
            )}
          </section>

          <section className="panel" aria-labelledby="decision-h">
            <h2 id="decision-h">Decision</h2>
            {r.outcome ? (
              <>
                <p>
                  <strong>{humanise(r.outcome)}</strong>
                </p>
                {r.outcomeReason && <p className="rd-reason">{r.outcomeReason}</p>}
                {canEdit && !closed && (
                  <form action={undoDecision.bind(null, id)}>
                    <button type="submit">Undo the decision</button>
                  </form>
                )}
              </>
            ) : canEdit && !closed ? (
              <form action={decide.bind(null, id)} className="rd-decide">
                <fieldset>
                  <legend className="sr-only">Outcome</legend>
                  {wf.outcomes.map((o) => (
                    <label key={o} className="rd-choice">
                      <input type="radio" name="outcome" value={o} required /> {humanise(o)}
                      {wf.reasonRequiredFor.includes(o) && <span className="note"> (needs a reason)</span>}
                    </label>
                  ))}
                </fieldset>
                <label htmlFor="reason">Reason</label>
                <textarea id="reason" name="reason" rows={3} maxLength={2000} />
                <button type="submit" className="primary">
                  Record decision
                </button>
              </form>
            ) : (
              <p className="note">No decision yet.</p>
            )}
          </section>

          <section className="panel" aria-labelledby="assignee-h">
            <h2 id="assignee-h">Assigned to</h2>
            {canEdit ? (
              <>
                <form action={assign.bind(null, id)} className="inline">
                  <label htmlFor="assignee" className="sr-only">
                    Assigned to
                  </label>
                  <select key={r.assigneeId} id="assignee" name="assignee" defaultValue={r.assigneeId ?? ""}>
                    <option value="">Nobody</option>
                    {d.members.map((m) => (
                      <option key={m.user.id} value={m.user.id}>
                        {m.user.name}
                      </option>
                    ))}
                    {r.assigneeId && !d.members.some((m) => m.user.id === r.assigneeId) && <option value={r.assigneeId}>{names(r.assigneeId)}</option>}
                  </select>
                  <button type="submit">Assign</button>
                </form>
                {r.assigneeId !== session.user.id && (
                  <form action={assignToMe.bind(null, id)}>
                    <button type="submit" className="link">
                      Assign to me
                    </button>
                  </form>
                )}
              </>
            ) : (
              <p>{r.assigneeId ? names(r.assigneeId) : "Nobody"}</p>
            )}
          </section>

          {canEdit && (
            <section className="panel" aria-labelledby="close-h">
              <h2 id="close-h">{closed ? "Closed" : "Close"}</h2>
              {closed ? (
                <>
                  <p className="note">Closed {dateTime(r.closedAt!, tz, clock)}. Reopen it to change its stage or decision.</p>
                  <form action={reopen.bind(null, id)}>
                    <button type="submit">Reopen</button>
                  </form>
                </>
              ) : (
                <>
                  <p className="note">Closing takes it out of the open list. Its stage and decision stay as they are.</p>
                  <form action={close.bind(null, id)}>
                    <button type="submit">Close</button>
                  </form>
                </>
              )}
            </section>
          )}

          <section className="panel" aria-labelledby="record-h">
            <h2 id="record-h">Record</h2>
            <p className="note">
              {keepDays
                ? `This form deletes responses ${keepDays} days after they're submitted. This one goes on ${dateTime(new Date(r.submittedAt!.getTime() + keepDays * 86_400_000), tz, clock).replace(/,.*$/, "")}.`
                : "This form keeps responses until someone deletes them."}
            </p>
            {role === "admin" && (
              <p>
                <Link href={`/docket/responses/${id}/redact`}>Redact answers…</Link>
              </p>
            )}
            {role === "admin" && (
              <form action={removeResponse.bind(null, id)}>
                <p className="note">Deleting removes the answers, files, notes and activity for good.</p>
                <p>
                  <label>
                    <input type="checkbox" name="confirm" value="yes" /> Yes, delete this response
                  </label>
                </p>
                <button type="submit" className="danger">
                  Delete response
                </button>
              </form>
            )}
          </section>
        </aside>
      </div>
    </div>
  );
}
