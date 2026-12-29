import { SEND_LATER } from "@platform/team/mail-schedule";
import { SEARCH_HELP } from "@platform/team/mail-search";
import type { MailLabel, MailView } from "@platform/team/server";
import type { Metadata } from "next";
import type { ComponentProps } from "react";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { Several } from "./several";
import { cancelScheduled, checkMail, discardDraft, removeSearch, rescheduleScheduled, saveSearch, setArchived, setFlagged, setTrashed } from "./actions";

export const metadata: Metadata = { title: "Mail" };
const VIEWS: { id: MailView | "drafts"; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "mine", label: "Assigned" },
  { id: "flagged", label: "Flagged" },
  { id: "snoozed", label: "Snoozed" },
  { id: "followups", label: "Follow-ups" },
  { id: "drafts", label: "Drafts" },
  { id: "sent", label: "Sent" },
  { id: "scheduled", label: "Scheduled" },
  { id: "archive", label: "Archive" },
  { id: "trash", label: "Trash" },
];

export default async function MailPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  // A label shows what has it wherever that is, apart from the trash.
  const view = p.label || p.view === "all" ? "all" : (VIEWS.find((v) => v.id === p.view)?.id ?? "inbox");
  const tz = await timeZone();
  const clock = await hourClock();
  const query = { mailboxId: p.box || undefined, view: view as MailView, labelId: p.label || undefined, q: p.q };
  const [boxes, labels, threads, drafts, scheduled, searches] = await Promise.all([
    orNotFound(team().mail.mailboxes(session)),
    team().mail.labels(session),
    view === "drafts" || view === "scheduled" ? [] : team().mail.threads(session, { ...query, view, tz }),
    view === "drafts" ? team().mail.drafts(session, { mailboxId: p.box || undefined, q: p.q }) : [],
    view === "scheduled" ? team().mail.scheduled(session, { mailboxId: p.box || undefined }) : [],
    team().mail.searches(session),
  ]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const href = (change: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ view: view === "inbox" || (view === "all" && p.label) ? undefined : view, label: p.label, box: p.box, q: p.q, ...change })) if (v) q.set(k, v);
    return q.size ? `/mail?${q}` : "/mail";
  };
  // Searches are kept without a label.
  const kept = p.label ? undefined : searches.find((x) => x.q === p.q && x.view === view && (x.mailboxId ?? undefined) === query.mailboxId);
  const find = (
    <div className="mails__find push">
    <form action="/mail" role="search">
      {view !== "inbox" && !p.label && <input type="hidden" name="view" value={view} />}
      {p.label && <input type="hidden" name="label" value={p.label} />}
      {p.box && <input type="hidden" name="box" value={p.box} />}
      <input type="search" name="q" defaultValue={p.q} placeholder="Search mail" aria-label="Search mail" />
    </form>
      <details className="pop">
        <summary>{p.q ? "Keep, or search better" : "How to search"}</summary>
        <div className="mail-help">
          {p.q && p.label && <p className="note">To keep this search, look in all mail instead of in one label.</p>}
          {p.q &&
            !p.label &&
            (kept ? (
              <p className="note">You keep this search as “{kept.name}”.</p>
            ) : (
              <ActionForm action={saveSearch.bind(null, p.q, view, query.mailboxId)} className="quick">
                <input name="name" required maxLength={60} placeholder="Name this search" aria-label="Name for this search" autoComplete="off" />
                <button>Keep it</button>
              </ActionForm>
            ))}
          <p className="note">Words are looked for in subjects, messages and senders. Add any of these:</p>
          <dl>
            {SEARCH_HELP.map((h) => (
              <div key={h.example}>
                <dt>
                  <code>{h.example}</code>
                </dt>
                <dd>{h.means}</dd>
              </div>
            ))}
          </dl>
        </div>
      </details>
    </div>
  );
  const problems = boxes.filter((b) => b.lastError);

  return (
    <div className="page">
      <header className="bar">
        <h1>Mail</h1>
        <nav aria-label="Mail views" className="tabs">
          {VIEWS.map((v) => (
            <Link key={v.id} href={href({ view: v.id === "inbox" ? undefined : v.id, label: undefined })} aria-current={view === v.id ? "page" : undefined}>
              {v.label}
            </Link>
          ))}
        </nav>
        {canEdit && boxes.length > 0 && (
          <Link href={p.box ? `/mail/new?box=${p.box}` : "/mail/new"} className="button button--primary push">
            Write
          </Link>
        )}
      </header>
      {problems.map((b) => (
        <p key={b.id} className="flash flash--error" role="status">
          {b.name}: {b.lastError} {b.signedOut && canEdit && <Link href="/mail/settings">Connect it again</Link>}
        </p>
      ))}
      {boxes.map(
        (b) =>
          b.stuck && (
            <p key={b.id} className="flash flash--error" role="status">
              {b.name}: changes to {b.stuck.count} {b.stuck.count === 1 ? "conversation" : "conversations"} couldn&apos;t be made in the mail account. {b.stuck.error} {canEdit && <Link href="/mail/settings">See what to do</Link>}
            </p>
          ),
      )}
      <div className="with-aside">
        <aside className="aside" aria-label="Mailboxes">
          <h2>Mailboxes</h2>
          <ul>
            <li>
              <Link href={href({ box: undefined })} aria-current={p.box ? undefined : "page"}>
                All
              </Link>
            </li>
            {boxes.map((b) => (
              <li key={b.id}>
                <Link href={href({ box: b.id })} aria-current={p.box === b.id ? "page" : undefined} title={b.address}>
                  {b.name} {!b.ownerId && <span className="count">shared</span>}
                  {b.unread > 0 && (
                    <span className="side__n">
                      {b.unread}
                      <span className="sr-only"> unread</span>
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
          {labels.length > 0 && (
            <>
              <h2>Labels</h2>
              <ul>
                {labels.map((l) => (
                  <li key={l.id}>
                    <Link href={href({ label: l.id, view: undefined })} aria-current={p.label === l.id ? "page" : undefined}>
                      {l.name} {l.shared && <span className="count">shared</span>}
                    </Link>
                  </li>
                ))}
              </ul>
            </>
          )}
          {searches.length > 0 && (
            <>
              <h2>Searches</h2>
              <ul>
                {searches.map((x) => (
                  <li key={x.id} className="mail-search">
                    <Link href={`/mail?${new URLSearchParams({ ...(x.view === "inbox" ? {} : { view: x.view }), ...(x.mailboxId ? { box: x.mailboxId } : {}), q: x.q })}`} aria-current={x.id === kept?.id ? "page" : undefined} title={x.q}>
                      {x.name}
                    </Link>
                    <ActionButton action={removeSearch.bind(null, x.id)} className="quiet" aria-label={`Remove the search ${x.name}`}>
                      ×
                    </ActionButton>
                  </li>
                ))}
              </ul>
            </>
          )}
          {boxes.some((b) => b.transport === "imap") && (
            <ActionButton action={checkMail} className="quiet">
              Check for new mail
            </ActionButton>
          )}
          {canEdit && <Link href="/mail/settings">Settings and rules</Link>}
        </aside>
        {boxes.length === 0 ? (
          <div className="empty">
            <p>No mailboxes yet. Connect your own account, or a shared address the whole team answers.</p>
            {canEdit && (
              <p>
                <Link href="/mail/settings">Set up a mailbox</Link>
              </p>
            )}
          </div>
        ) : view === "scheduled" ? (
          <div>
            <div className="several">{find}</div>
            {scheduled.length === 0 ? (
              <div className="empty">
                <p>{p.q ? "No mail matches that." : "Nothing scheduled. Choose “Send later” when writing a message."}</p>
              </div>
            ) : (
              <ul className="rows">
                {scheduled.map((m) => (
                  <li key={m.id} data-row className="row mail-scheduled">
                    <span className="dot" />
                    <Link href={`/mail/${m.threadId}`} className="row__main row__main--mail">
                      <span className="row__from">{m.to.map((a) => a.name || a.address).join(", ") || "No recipients"}</span>
                      <span className="row__line">
                        <span className="row__subject">{m.subject || "(no subject)"}</span> <span className="row__snip">{m.text.replace(/\s+/g, " ").trim().slice(0, 200)}</span>
                      </span>
                      <span className="row__tags">
                        <span className="kind is-urgent">scheduled {fullDate(m.sendAt!, tz, clock)}</span>
                        {boxes.length > 1 && <span className="kind">{m.mailboxName}</span>}
                        {m.authorName && <span className="kind">{m.authorName}</span>}
                      </span>
                    </Link>
                    <time dateTime={m.sendAt!.toISOString()} title={fullDate(m.sendAt!, tz, clock)}>
                      {brief(m.sendAt!, tz, clock)}
                    </time>
                    {canEdit && (
                      <span className="mail-scheduled__acts">
                        <ActionButton action={cancelScheduled.bind(null, m.id, true)} className="quiet" confirm="Cancel this scheduled send? It will be saved as a draft." aria-label={`Cancel scheduled send: ${m.subject || "no subject"}`}>
                          Cancel
                        </ActionButton>
                        <details className="pop mail-scheduled__reschedule">
                          <summary>Reschedule</summary>
                          <ActionForm action={rescheduleScheduled.bind(null, m.id)} className="inline">
                            {SEND_LATER.map((s) => (
                              <button key={s.id} name="preset" value={s.id} className="quiet">
                                {s.label}
                              </button>
                            ))}
                          </ActionForm>
                          <ActionForm action={rescheduleScheduled.bind(null, m.id)} className="fields">
                            <label>
                              Send at
                              <input type="datetime-local" name="at" required />
                            </label>
                            <button>Reschedule</button>
                          </ActionForm>
                        </details>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ) : drafts.length > 0 ? (
          <div>
          <div className="several">{find}</div>
          <ul className="rows">
            {drafts.map((d) => (
              <li key={d.id} data-row className="row">
                <Link href={d.threadId ? `/mail/${d.threadId}` : `/mail/new?draft=${d.id}`} className="row__main row__main--mail">
                  <span className="row__from">{d.to.trim() || "Nobody yet"}</span>
                  <span className="row__line">
                    <span className="row__subject">{d.subject.trim() || (d.threadId ? "Reply" : "(no subject)")}</span> <span className="row__snip">{d.text.replace(/\s+/g, " ").trim().slice(0, 200)}</span>
                  </span>
                </Link>
                {boxes.length > 1 && <span className="kind">{d.mailboxName}</span>}
                <time dateTime={d.updatedAt.toISOString()} title={fullDate(d.updatedAt, tz, clock)}>
                  {brief(d.updatedAt, tz, clock)}
                </time>
                {canEdit && <ActionButton action={discardDraft.bind(null, d.id, d.rev)} confirm="Throw away this draft?" className="quiet" aria-label={`Discard draft: ${d.subject || d.to || "no subject"}`}>
                  Discard
                </ActionButton>}
              </li>
            ))}
          </ul>
          </div>
        ) : threads.length === 0 ? (
          <div>
          <div className="several">{find}</div>
          <div className="empty">
            <p>{p.q ? "No mail matches that." : view === "inbox" ? "Nothing waiting. Archived mail is under Archive." : view === "followups" ? "No follow-ups due. Set a reminder when writing, or from a conversation." : view === "drafts" ? "No drafts. What you start writing is kept here, and only you see it." : view === "trash" ? "Nothing in the trash." : view === "snoozed" ? "Nothing snoozed. Snoozed mail leaves the inbox and comes back when you say." : "Nothing here."}</p>
          </div>
          </div>
        ) : (
          <List view={view as MailView} labels={canEdit ? labels : null} ids={threads.map((t) => t.id)} query={query} unread={threads.some((t) => t.unread)} find={find}>
          <ul className="rows">
            {threads.map((t) => (
              <li key={t.id} data-row className={t.unread ? "row row--unread" : "row"}>
                {canEdit && (
                  <label className="row__pick">
                    <input type="checkbox" name="thread" value={t.id} data-hotkey="x" aria-label={`Choose: ${t.subject}`} />
                  </label>
                )}
                <span className={t.unread ? "dot dot--new" : "dot"}>{t.unread && <span className="sr-only">Unread</span>}</span>
                <Link href={`/mail/${t.id}`} className="row__main row__main--mail">
                  <span className="row__from">
                    {t.people.join(", ")} {t.count > 1 && <span className="count">{t.count}</span>}
                  </span>
                  <span className="row__line">
                    <span className="row__subject">{t.subject}</span> <span className="row__snip">{t.snippet}</span>
                  </span>
                  {(t.snoozedUntil || t.remindIfNoReplyAt || t.labels.length > 0 || t.flagged || t.mutedAt || t.isShared || t.assigneeName) && (
                    <span className="row__tags">
                    {t.needsFollowUp && <span className="kind is-urgent">Needs follow-up</span>}
                    {t.remindIfNoReplyAt && !t.needsFollowUp && <span className="kind">follow-up {brief(t.remindIfNoReplyAt, tz, clock)}</span>}
                    {t.snoozedUntil && <span className="kind">until {brief(t.snoozedUntil, tz, clock)}</span>}
                    {t.labels.map((l) => (
                      <span key={l.id} className="kind">
                        {l.name}
                      </span>
                    ))}
                    {t.flagged && <span className="kind">flagged</span>}
                    {t.mutedAt && <span className="kind">muted</span>}
                    {t.isShared && <span className="kind">shared in chat</span>}
                    {t.assigneeName && <span className="kind">{t.assigneeName}</span>}
                    </span>
                  )}
                </Link>
                <time dateTime={t.lastAt.toISOString()} title={fullDate(t.lastAt, tz, clock)}>
                  {brief(t.lastAt, tz, clock)}
                </time>
                {canEdit && t.trashedAt && (
                  <ActionButton action={setTrashed.bind(null, t.id, false)} className="quiet" aria-label={`Restore: ${t.subject}`}>
                    Restore
                  </ActionButton>
                )}
                {canEdit && !t.trashedAt && (
                  <>
                    <ActionButton action={setFlagged.bind(null, t.id, !t.flagged)} hotkey="s" className="quiet" aria-label={`${t.flagged ? "Remove flag" : "Flag"}: ${t.subject}`}>
                      {t.flagged ? "Unflag" : "Flag"}
                    </ActionButton>
                    <ActionButton action={setArchived.bind(null, t.id, !t.archivedAt)} hotkey="e" className="quiet" aria-label={`${t.archivedAt ? "Move to inbox" : "Archive"}: ${t.subject}`}>
                      {t.archivedAt ? "To inbox" : "Archive"}
                    </ActionButton>
                    <ActionButton action={setTrashed.bind(null, t.id, true)} hotkey="#" className="quiet" aria-label={`Delete: ${t.subject}`}>
                      Delete
                    </ActionButton>
                  </>
                )}
              </li>
            ))}
          </ul>
          </List>
        )}
      </div>
    </div>
  );
}

/** Those who can only look have nothing to choose conversations for. */
function List({ labels, find, children, ...rest }: Omit<ComponentProps<typeof Several>, "labels"> & { labels: MailLabel[] | null }) {
  if (labels) return <Several {...rest} labels={labels} find={find}>{children}</Several>;
  return (
    <div>
      <div className="several">{find}</div>
      {children}
    </div>
  );
}
