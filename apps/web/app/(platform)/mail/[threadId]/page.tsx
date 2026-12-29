import { FOLLOW_UP_PRESETS } from "@platform/team/mail-followup";
import { answerTo, type MailAddress } from "@platform/team/server";
import type { Metadata } from "next";
import type { ReactNode } from "react";
import Link from "@/components/link";
import { Approved } from "@/components/approved";
import { Assist } from "@/components/assist";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Mute } from "@/components/mute";
import { Linked, PeopleOptions } from "@/components/record";
import { Rich } from "@/components/rich";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { bytes } from "@/lib/bytes";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { splitQuote } from "@/lib/quote";
import { SNOOZES } from "@platform/team/snooze";
import { hourClock, timeZone } from "@/lib/time";
import { addSender } from "../../contacts/actions";
import { saveAttachment } from "../../files/actions";
import { makeTaskFrom } from "../../tasks/actions";
import { Original } from "../original";
import { addLabel, addNote, archiveAndLeave, assignThread, blockSender, clearFollowUp, forward, markUnread, openThread, retry, setArchived, setFlagged, setFollowUp, setLabel, setTrashed, snooze, trashAndLeave, unsnooze } from "../actions";
import { MuteThread } from "./mute";
import { Others } from "./others";
import { Reply } from "./reply";

type Props = { params: Promise<{ threadId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().mail.thread(await requireSession(), (await params).threadId))).thread.subject };
}

const show = (a: MailAddress) => (a.name ? `${a.name} <${a.address}>` : a.address);
const quoted = (a: MailAddress) => (a.name ? `"${a.name.replaceAll('"', "")}" <${a.address}>` : a.address);

/** A message as text, or with a way to see it as its sender laid it out. */
function Laid({ out, id, from, children }: { out: { rich: boolean; remote: boolean } | null; id: string; from: string; children: ReactNode }) {
  return out ? <Original id={id} from={from} rich={out.rich} remote={out.remote}>{children}</Original> : children;
}

export default async function ThreadPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { reply } = await searchParams;
  const { threadId: id } = await params;
  const [{ thread, mailbox, messages, linked, labels }, seen, draft, tz, usable, snippets] = await Promise.all([orNotFound(team().mail.thread(session, id)), orNotFound(team().shares.seenBy(session, { kind: "thread", id })), team().mail.draft(session, { threadId: id }), timeZone(), team().mail.labels(session), team().mail.snippets(session)]);
  const clock = await hourClock();
  // Kept apart from the messages, and never sent with them.
  const notes = mailbox.shared ? await team().mail.notes(session, id) : [];
  const choices = usable.filter((l) => l.shared === mailbox.shared);
  const approvals = await team().assistant.approvals(session, "mail", messages.map((m) => m.id));
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  // Someone else's mail, shared to read: answering and filing it stay with them.
  const canAct = canEdit && mailbox.mine;
  const needsFollowUp = !!thread.remindIfNoReplyAt && thread.remindIfNoReplyAt.getTime() <= Date.now();
  const last = messages.filter((m) => m.state === "received").at(-1);
  const latest = last ?? messages.at(-1)!;
  const notUs = (a: MailAddress) => a.address !== mailbox.address;
  const to = last ? answerTo(last, mailbox.address) : latest.to;
  const everyone = last ? [...last.to, ...last.cc].filter((a) => notUs(a) && !to.some((t) => t.address === a.address)) : latest.cc;
  const outside = [...new Map(messages.flatMap((m) => [m.from, ...m.to, ...m.cc]).filter(notUs).map((a) => [a.address, a])).values()];
  const known = await team().contacts.byEmail(session, outside.map((a) => a.address));

  return (
    <div className="page">
      <Seen action={openThread.bind(null, id, canAct)} on={String(messages.length)} />
      <p className="crumb">
        <Link href="/mail" data-hotkey="u">
          Mail
        </Link>{" "}
        / {mailbox.name} {thread.trashedAt && <span className="kind">in the trash</span>} {thread.mutedAt && <span className="kind">muted</span>} {thread.snoozedUntil && <span className="kind">snoozed until {fullDate(thread.snoozedUntil, tz, clock)}</span>}{" "}
        {needsFollowUp && <span className="kind is-urgent">Needs follow-up</span>}{" "}
        {thread.remindIfNoReplyAt && !needsFollowUp && <span className="kind">follow-up due {fullDate(thread.remindIfNoReplyAt, tz, clock)}</span>} <SeenByBadge seen={seen} />
      </p>
      <header className="bar">
        <h1>{thread.subject}</h1>
        {!canEdit && <Assist session={session} about={{ kind: "thread", id }} push />}
        {canEdit && (
          <div className="push inline">
            <Assist session={session} about={{ kind: "thread", id }} />
            {canAct && (
              <>
                <ActionButton action={setFlagged.bind(null, id, !thread.flagged)} hotkey="s">
                  {thread.flagged ? "Remove flag" : "Flag"}
                </ActionButton>
                {thread.trashedAt ? (
                  <ActionButton action={setTrashed.bind(null, id, false)}>Restore</ActionButton>
                ) : (
                  <>
                    <ActionButton action={thread.archivedAt ? setArchived.bind(null, id, false) : archiveAndLeave.bind(null, id)} hotkey="e">
                      {thread.archivedAt ? "Move to inbox" : "Archive"}
                    </ActionButton>
                    <ActionButton action={trashAndLeave.bind(null, id)} hotkey="#">
                      Delete
                    </ActionButton>
                  </>
                )}
                <ActionButton action={markUnread.bind(null, id)}>Mark unread</ActionButton>
              </>
            )}
            <ActionButton action={makeTaskFrom.bind(null, `thread:${id}`)} title={mailbox.shared ? undefined : "Only you will see it, until you open it to everyone"}>
              Make a task
            </ActionButton>
          </div>
        )}
      </header>
      <div className="record">
        <div className="record__main">
          {mailbox.shared && <Others threadId={id} me={session.user.id} />}
          <ol className="mails">
            {messages.map((m, i) => {
              const { body, quote } = splitQuote(m.text);
              return (
                <li key={m.id}>
                  <details open={i === messages.length - 1 || i === messages.length - 2 || m.state === "failed"}>
                    <summary>
                      <strong>{m.from.name || m.from.address}</strong>
                      {m.authorName && !m.from.name.includes(m.authorName) && <span className="note"> ({m.authorName})</span>}
                      <span className="mails__peek">{body.slice(0, 120)}</span>
                      <time dateTime={m.sentAt.toISOString()} title={fullDate(m.sentAt, tz, clock)}>
                        {brief(m.sentAt, tz, clock)}
                      </time>
                    </summary>
                    <p className="mails__to">
                      {show(m.from)} to {m.to.map(show).join(", ") || "undisclosed recipients"}
                      {m.cc.length > 0 && `, cc ${m.cc.map(show).join(", ")}`}
                      {m.bcc.length > 0 && `, bcc ${m.bcc.map(show).join(", ")}`}
                      {m.replyTo.some((a) => a.address !== m.from.address) && ` · asks for replies to ${m.replyTo.map((a) => a.address).join(", ")}`}
                    </p>
                    <Approved list={approvals.get(m.id)} tz={tz} />
                    {(m.state === "queued" || m.state === "sending") && (
                      <p className="mails__state">{m.error ? `${m.error} It will be tried again.` : m.state === "queued" && m.sendAt && m.sendAt.getTime() > Date.now() ? `Scheduled for ${fullDate(m.sendAt, tz, clock)}` : "Sending…"}</p>
                    )}
                    {m.state === "failed" && (
                      <p className="mails__state is-late" role="status">
                        Not sent. {m.error}{" "}
                        {canAct && (
                          <ActionButton action={retry.bind(null, m.id)} className="quiet">
                            Try again
                          </ActionButton>
                        )}
                      </p>
                    )}
                    <Laid out={m.original} id={m.id} from={m.from.name || m.from.address}>
                      <div className="mails__body">{body || <span className="note">No text in this message.</span>}</div>
                      {quote && (
                        <details className="mails__quote">
                          <summary>Earlier messages quoted</summary>
                          <div className="mails__body">{quote}</div>
                        </details>
                      )}
                    </Laid>
                    {m.attachments.length > 0 && (
                      <ul className="files">
                        {m.attachments.map((a) => (
                          <li key={a.id}>
                            <a href={`/api/mail/attachments/${a.id}`} download>
                              {a.name}
                            </a>{" "}
                            <span className="count">{bytes(a.size)}</span>
                            {canEdit && (
                              <ActionButton action={saveAttachment.bind(null, a.id)} className="quiet" aria-label={`Save to files: ${a.name}`}>
                                Save to files
                              </ActionButton>
                            )}
                          </li>
                        ))}
                      </ul>
                    )}
                    {canAct && (i < messages.length - 1 || m.state === "received") && (
                      <p className="mails__act">
                        {i < messages.length - 1 && (
                          <ActionButton action={forward.bind(null, m.id)} className="quiet" aria-label={`Forward the message from ${m.from.name || m.from.address}`}>
                            Forward
                          </ActionButton>
                        )}
                        {m.state === "received" && notUs(m.from) && (
                          <ActionButton
                            action={blockSender.bind(null, id, m.from.address)}
                            className="quiet"
                            confirm={`Block ${m.from.address}? This conversation, and any new one they start, goes to the trash${mailbox.shared ? `, for everyone who uses ${mailbox.name}` : ""}. You can take it back in Mail's settings.`}
                            aria-label={`Block ${m.from.address}`}
                          >
                            Block sender
                          </ActionButton>
                        )}
                      </p>
                    )}
                  </details>
                </li>
              );
            })}
          </ol>
          {canAct && <Reply writing={reply !== undefined} threadId={id} mailboxId={mailbox.id} newest={messages.at(-1)!.id} to={to.map(quoted).join(", ")} cc={everyone.map(quoted).join(", ")} draft={draft ?? undefined} signature={mailbox.signature} snippets={snippets} />}
          {mailbox.shared && (
            <section className="talk mail-notes" aria-labelledby="notes-h">
              <h2 id="notes-h">Notes for the team</h2>
              <p className="note">Only people in the workspace see these. They&apos;re never sent with the mail.</p>
              {notes.length > 0 && (
                <ol>
                  {notes.map(
                    (n) =>
                      n.type === "comment" && (
                        <li key={n.row.id} className="talk__comment">
                          <p className="talk__by">
                            <strong>{n.name}</strong>{" "}
                            <time dateTime={n.at.toISOString()} title={fullDate(n.at, tz, clock)}>
                              {brief(n.at, tz, clock)}
                            </time>
                          </p>
                          <Rich text={n.row.body} />
                        </li>
                      ),
                  )}
                </ol>
              )}
              <ActionForm action={addNote.bind(null, id)} reset className="talk__form">
                <MentionInput name="body" label="Note" placeholder="Write a note. @ tells someone, or links a task or note…" rows={2} required />
                <button type="submit">Add note</button>
              </ActionForm>
            </section>
          )}
        </div>
        <aside className="record__side" aria-label="Details">
          {canAct && !thread.trashedAt && (
            <section className="block" aria-labelledby="followup-h">
              <h2 id="followup-h">Follow-up</h2>
              {thread.remindIfNoReplyAt ? (
                <>
                  <p className={needsFollowUp ? "mail-followup__due is-urgent" : "mail-followup__set"}>
                    {needsFollowUp ? "Needs follow-up" : `Reminder ${fullDate(thread.remindIfNoReplyAt, tz, clock)}`}
                  </p>
                  <ActionButton action={clearFollowUp.bind(null, id)} className="quiet">
                    Clear reminder
                  </ActionButton>
                </>
              ) : (
                <p className="note">Prompt yourself if nobody answers.</p>
              )}
              <ActionForm action={setFollowUp.bind(null, id)} className="inline">
                {FOLLOW_UP_PRESETS.map((f) => (
                  <button key={f.id} name="preset" value={f.id} className="quiet">
                    {f.label}
                  </button>
                ))}
              </ActionForm>
              <details>
                <summary>Another time</summary>
                <ActionForm action={setFollowUp.bind(null, id)} className="fields">
                  <label>
                    Remind at
                    <input type="datetime-local" name="at" required />
                  </label>
                  <button>Set reminder</button>
                </ActionForm>
              </details>
            </section>
          )}
          {canAct && !thread.trashedAt && (
            <section className="block" aria-labelledby="snooze-h">
              <h2 id="snooze-h">Snooze</h2>
              {thread.snoozedUntil ? (
                <ActionButton action={unsnooze.bind(null, id)}>Back to the inbox now</ActionButton>
              ) : (
                <>
                  <ActionForm action={snooze.bind(null, id)} className="inline">
                    {SNOOZES.map((s) => (
                      <button key={s.id} name="until" value={s.id} className="quiet">
                        {s.label}
                      </button>
                    ))}
                  </ActionForm>
                  <details>
                    <summary>Another time</summary>
                    <ActionForm action={snooze.bind(null, id)} className="fields">
                      <label>
                        Until
                        <input type="datetime-local" name="at" required />
                      </label>
                      <button>Snooze</button>
                    </ActionForm>
                  </details>
                </>
              )}
            </section>
          )}
          {canAct && (
            <section className="block" aria-labelledby="labels-h">
              <h2 id="labels-h">Labels</h2>
              <div className="inline">
                {choices.map((l) => {
                  const on = labels.some((x) => x.id === l.id);
                  return (
                    <ActionButton key={l.id} action={setLabel.bind(null, id, l.id, !on)} className={on ? "tick tick--on" : "tick"} aria-pressed={on}>
                      {l.name}
                    </ActionButton>
                  );
                })}
              </div>
              <ActionForm action={addLabel.bind(null, id, mailbox.shared)} reset className="quick">
                <input name="name" required maxLength={40} placeholder="New label" aria-label="New label" autoComplete="off" />
                <button className="quiet">Add</button>
              </ActionForm>
              {mailbox.shared && <p className="note">Everyone in the workspace uses these.</p>}
            </section>
          )}
          {canAct && (
            <section className="block" aria-labelledby="mute-h">
              <h2 id="mute-h">Answers</h2>
              <MuteThread id={id} muted={thread.mutedAt !== null} />
              <p className="note">{thread.mutedAt ? "Answers don't bring this back to the inbox, and nobody is told of them." : `Muting takes it out of the inbox and keeps answers out${mailbox.shared ? ", for everyone who uses this mailbox" : ""}.`}</p>
            </section>
          )}
          {mailbox.shared && (
            <ActionForm action={assignThread.bind(null, id)} auto className="fields block" key={thread.assigneeId}>
              <fieldset disabled={!canEdit}>
                <legend className="sr-only">Assignment</legend>
                <label>
                  Assigned to
                  <select name="assignee" defaultValue={thread.assigneeId ?? ""}>
                    <PeopleOptions members={members} />
                  </select>
                </label>
              </fieldset>
            </ActionForm>
          )}
          <section className="block" aria-labelledby="people-h">
            <h2 id="people-h">People</h2>
            <ul className="linked">
              {outside.map((a) => {
                const c = known.get(a.address);
                return (
                  <li key={a.address}>
                    {c ? (
                      <Link href={`/contacts/${c.id}`}>
                        <span>{c.name}</span>
                        <span className="linked__detail">{c.company || a.address}</span>
                      </Link>
                    ) : (
                      <span className="linked__plain">
                        <span>{a.name || a.address}</span>
                        {canEdit && (
                          <ActionButton action={addSender.bind(null, a.name, a.address)} className="quiet" aria-label={`Add contact: ${a.name || a.address}`}>
                            Add contact
                          </ActionButton>
                        )}
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>
          <Sharing session={session} about={{ kind: "thread", id }} seen={seen} note="That includes files, and messages that arrive in this conversation later." />
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "thread", id }} />
        </aside>
      </div>
    </div>
  );
}
