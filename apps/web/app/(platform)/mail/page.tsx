import type { MailView } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { checkMail, discardDraft, setArchived, setFlagged, setTrashed } from "./actions";

export const metadata: Metadata = { title: "Mail" };
const VIEWS: { id: MailView | "drafts"; label: string }[] = [
  { id: "inbox", label: "Inbox" },
  { id: "mine", label: "Assigned" },
  { id: "flagged", label: "Flagged" },
  { id: "drafts", label: "Drafts" },
  { id: "sent", label: "Sent" },
  { id: "archive", label: "Archive" },
  { id: "trash", label: "Trash" },
];

export default async function MailPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const view = VIEWS.find((v) => v.id === p.view)?.id ?? "inbox";
  const [boxes, threads, drafts, tz] = await Promise.all([orNotFound(team().mail.mailboxes(session)), view === "drafts" ? [] : team().mail.threads(session, { mailboxId: p.box || undefined, view, q: p.q }), view === "drafts" ? team().mail.drafts(session, { mailboxId: p.box || undefined, q: p.q }) : [], timeZone()]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const href = (change: Record<string, string | undefined>) => {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries({ view: view === "inbox" ? undefined : view, box: p.box, q: p.q, ...change })) if (v) q.set(k, v);
    return q.size ? `/mail?${q}` : "/mail";
  };
  const problems = boxes.filter((b) => b.lastError);

  return (
    <div className="page">
      <header className="bar">
        <h1>Mail</h1>
        <nav aria-label="Mail views" className="tabs">
          {VIEWS.map((v) => (
            <Link key={v.id} href={href({ view: v.id === "inbox" ? undefined : v.id })} aria-current={view === v.id ? "page" : undefined}>
              {v.label}
            </Link>
          ))}
        </nav>
        <form action="/mail" role="search" className="push mails__find">
          {view !== "inbox" && <input type="hidden" name="view" value={view} />}
          {p.box && <input type="hidden" name="box" value={p.box} />}
          <input type="search" name="q" defaultValue={p.q} placeholder="Search mail" aria-label="Search mail" />
        </form>
        {canEdit && boxes.length > 0 && (
          <Link href={p.box ? `/mail/new?box=${p.box}` : "/mail/new"} className="button button--primary">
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
          {boxes.some((b) => b.transport === "imap") && (
            <ActionButton action={checkMail} className="quiet">
              Check for new mail
            </ActionButton>
          )}
          {canEdit && <Link href="/mail/settings">Set up mailboxes</Link>}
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
        ) : drafts.length > 0 ? (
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
                <time dateTime={d.updatedAt.toISOString()} title={fullDate(d.updatedAt, tz)}>
                  {brief(d.updatedAt, tz)}
                </time>
                <ActionButton action={discardDraft.bind(null, d.id)} confirm="Throw away this draft?" className="quiet" aria-label={`Discard draft: ${d.subject || d.to || "no subject"}`}>
                  Discard
                </ActionButton>
              </li>
            ))}
          </ul>
        ) : threads.length === 0 ? (
          <div className="empty">
            <p>{p.q ? "No mail matches that." : view === "inbox" ? "Nothing waiting. Archived mail is under Archive." : view === "drafts" ? "No drafts. What you start writing is kept here, and only you see it." : view === "trash" ? "Nothing in the trash." : "Nothing here."}</p>
          </div>
        ) : (
          <ul className="rows">
            {threads.map((t) => (
              <li key={t.id} data-row className={t.unread ? "row row--unread" : "row"}>
                <span className={t.unread ? "dot dot--new" : "dot"}>{t.unread && <span className="sr-only">Unread</span>}</span>
                <Link href={`/mail/${t.id}`} className="row__main row__main--mail">
                  <span className="row__from">
                    {t.people.join(", ")} {t.count > 1 && <span className="count">{t.count}</span>}
                  </span>
                  <span className="row__line">
                    <span className="row__subject">{t.subject}</span> <span className="row__snip">{t.snippet}</span>
                  </span>
                </Link>
                {t.flagged && <span className="kind">flagged</span>}
                {t.isShared && <span className="kind">shared in chat</span>}
                {t.assigneeName && <span className="kind">{t.assigneeName}</span>}
                <time dateTime={t.lastAt.toISOString()} title={fullDate(t.lastAt, tz)}>
                  {brief(t.lastAt, tz)}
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
        )}
      </div>
    </div>
  );
}
