import type { MailAddress } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Linked, PeopleOptions } from "@/components/record";
import { Seen } from "@/components/shell";
import { bytes } from "@/lib/bytes";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { splitQuote } from "@/lib/quote";
import { timeZone } from "@/lib/time";
import { addSender } from "../../contacts/actions";
import { saveAttachment } from "../../files/actions";
import { makeTaskFrom } from "../../tasks/actions";
import { archiveAndLeave, assignThread, compose, markUnread, openThread, retry, setArchived, shareThread } from "../actions";
import { Reply } from "./reply";

type Props = { params: Promise<{ threadId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().mail.thread(await requireSession(), (await params).threadId))).thread.subject };
}

const show = (a: MailAddress) => (a.name ? `${a.name} <${a.address}>` : a.address);
const quoted = (a: MailAddress) => (a.name ? `"${a.name.replaceAll('"', "")}" <${a.address}>` : a.address);

export default async function ThreadPage({ params }: Props) {
  const session = await requireSession();
  const { threadId: id } = await params;
  const [{ thread, mailbox, messages, linked }, channels, tz] = await Promise.all([orNotFound(team().mail.thread(session, id)), team().chat.channels(session), timeZone()]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const last = messages.filter((m) => m.state === "received").at(-1);
  const latest = last ?? messages.at(-1)!;
  const notUs = (a: MailAddress) => a.address !== mailbox.address;
  const to = last ? [last.from] : latest.to;
  const everyone = last ? [...last.to, ...last.cc].filter((a) => notUs(a) && a.address !== last.from.address) : latest.cc;
  const outside = [...new Map(messages.flatMap((m) => [m.from, ...m.to, ...m.cc]).filter(notUs).map((a) => [a.address, a])).values()];
  const known = await team().contacts.byEmail(session, outside.map((a) => a.address));

  return (
    <div className="page">
      <Seen action={openThread.bind(null, id, canEdit)} on={String(messages.length)} />
      <p className="crumb">
        <Link href="/mail" data-hotkey="u">
          Mail
        </Link>{" "}
        / {mailbox.name}
      </p>
      <header className="bar">
        <h1>{thread.subject}</h1>
        {canEdit && (
          <div className="push inline">
            <ActionButton action={thread.archivedAt ? setArchived.bind(null, id, false) : archiveAndLeave.bind(null, id)} hotkey="e">
              {thread.archivedAt ? "Move to inbox" : "Archive"}
            </ActionButton>
            <ActionButton action={markUnread.bind(null, id)}>Mark unread</ActionButton>
            <ActionButton action={makeTaskFrom.bind(null, `thread:${id}`, !mailbox.shared)} {...(mailbox.shared ? {} : { confirm: "Make a task from this mail? Everyone in the workspace will see the task, with the newest message's text in it." })}>
              Make a task
            </ActionButton>
          </div>
        )}
      </header>
      <div className="record">
        <div className="record__main">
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
                      <time dateTime={m.sentAt.toISOString()} title={fullDate(m.sentAt, tz)}>
                        {brief(m.sentAt, tz)}
                      </time>
                    </summary>
                    <p className="mails__to">
                      {show(m.from)} to {m.to.map(show).join(", ") || "undisclosed recipients"}
                      {m.cc.length > 0 && `, cc ${m.cc.map(show).join(", ")}`}
                    </p>
                    {(m.state === "queued" || m.state === "sending") && <p className="mails__state">{m.error ? `${m.error} It will be tried again.` : "Sending…"}</p>}
                    {m.state === "failed" && (
                      <p className="mails__state is-late" role="status">
                        Not sent. {m.error}{" "}
                        {canEdit && (
                          <ActionButton action={retry.bind(null, m.id)} className="quiet">
                            Try again
                          </ActionButton>
                        )}
                      </p>
                    )}
                    <div className="mails__body">{body || <span className="note">No text in this message.</span>}</div>
                    {quote && (
                      <details className="mails__quote">
                        <summary>Earlier messages quoted</summary>
                        <div className="mails__body">{quote}</div>
                      </details>
                    )}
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
                  </details>
                </li>
              );
            })}
          </ol>
          {canEdit && <Reply action={compose.bind(null, id)} mailboxId={mailbox.id} to={to.map(quoted).join(", ")} cc={everyone.map(quoted).join(", ")} />}
        </div>
        <aside className="record__side" aria-label="Details">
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
          <Linked items={linked}>
            <details className="edit">
              <summary>Share in chat</summary>
              <ActionForm action={shareThread.bind(null, id, thread.subject)} className="fields">
                <label>
                  Where
                  <select name="channel" required>
                    {channels.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.type === "dm" ? c.label : `#${c.name}`}
                      </option>
                    ))}
                  </select>
                </label>
                <MentionInput name="body" label="Say something" showLabel rows={2} />
                {!mailbox.shared && <p className="note">This is a personal mailbox: others will see the subject, but can&apos;t open the mail.</p>}
                <button>Share</button>
              </ActionForm>
            </details>
          </Linked>
        </aside>
      </div>
    </div>
  );
}
