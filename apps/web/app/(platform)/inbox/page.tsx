import { kindLabel } from "@platform/team/model";
import { INBOX_SHOW, type InboxItem, type InboxShow } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { setDone } from "./actions";

export const metadata: Metadata = { title: "Inbox" };

function what(n: InboxItem): string {
  switch (n.type) {
    case "mention":
      return "mentioned you in";
    case "assigned":
      return "gave you";
    case "comment":
      return "commented on";
    case "reply":
      return "replied to";
    case "dm":
      return "sent you a message";
    case "mail":
      return "New mail in";
    case "invited":
      return "added you to";
    case "booked":
      return "Someone booked";
    case "answered":
      return "A guest answered about";
  }
}

const SHOW_LABEL: Record<InboxShow, string> = { mail: "Mail", chat: "Chat", tasks: "Tasks", notes: "Notes and canvases", events: "Events" };

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const done = p.view === "done";
  const unread = p.view === "unread";
  const show = p.show && Object.hasOwn(INBOX_SHOW, p.show) ? (p.show as InboxShow) : undefined;
  const [items, tz] = await Promise.all([orNotFound(team().inbox.list(session, { done, unread, show })), timeZone()]);
  const href = (change: { view?: string | undefined; show?: string | undefined }) => {
    const q = new URLSearchParams(Object.entries({ view: done || unread ? p.view : undefined, show, ...change }).flatMap(([k, v]) => (v ? [[k, v]] : [])));
    return q.size ? `/inbox?${q}` : "/inbox";
  };
  return (
    <div className="page">
      <header className="bar">
        <h1>Inbox</h1>
        <nav aria-label="Inbox views" className="tabs">
          <Link href={href({ view: undefined })} aria-current={done || unread ? undefined : "page"}>
            All
          </Link>
          <Link href={href({ view: "unread" })} aria-current={unread ? "page" : undefined}>
            Unread
          </Link>
          <Link href={href({ view: "done" })} aria-current={done ? "page" : undefined}>
            Done
          </Link>
        </nav>
        {!done && items.length > 1 && (
          <ActionButton action={setDone.bind(null, items.map((n) => n.id), true)} className="push">
            Mark all {items.length} done
          </ActionButton>
        )}
      </header>
      <nav aria-label="Kind" className="tabs tabs--small">
        <Link href={href({ show: undefined })} aria-current={show ? undefined : "page"}>
          Everything
        </Link>
        {(Object.keys(SHOW_LABEL) as InboxShow[]).map((k) => (
          <Link key={k} href={href({ show: k })} aria-current={k === show ? "page" : undefined}>
            {SHOW_LABEL[k]}
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <div className="empty">
          <p>{show ? "Nothing of this kind here." : unread ? "Nothing unread." : done ? "Nothing here yet. Things you mark done are kept here." : "All clear. Mentions, assignments, replies, direct messages and mail for you arrive here."}</p>
        </div>
      ) : (
        <>
          <p className="under hint">
            <kbd>j</kbd> <kbd>k</kbd> to move, <kbd>o</kbd> to open, <kbd>e</kbd> for {done ? "back to the inbox" : "done"}
          </p>
          <ul className="rows">
            {items.map((n) => (
              <li key={n.id} data-row className={n.readAt ? "row" : "row row--unread"}>
                <span className={n.readAt ? "dot" : "dot dot--new"}>{!n.readAt && <span className="sr-only">Unread</span>}</span>
                <Link href={n.about.href} className="row__main">
                  <span className="row__line">
                    {n.actorName ? `${n.actorName} ` : ""}
                    {what(n)} {n.type !== "dm" && <strong>{n.about.title}</strong>}
                  </span>
                  {n.excerpt && n.excerpt !== n.about.title && <span className="row__sub">{n.excerpt}</span>}
                </Link>
                <span className="kind">{kindLabel(n.about.kind)}</span>
                <time dateTime={n.createdAt.toISOString()} title={fullDate(n.createdAt, tz)}>
                  {brief(n.createdAt, tz)}
                </time>
                <ActionButton action={setDone.bind(null, [n.id], !done)} hotkey="e" className="quiet" aria-label={`${done ? "Move back" : "Done"}: ${n.about.title}`}>
                  {done ? "Move back" : "Done"}
                </ActionButton>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
