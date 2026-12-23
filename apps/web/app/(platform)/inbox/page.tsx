import { kindLabel } from "@platform/team/model";
import type { InboxItem } from "@platform/team/server";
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
    case "answered":
      return "A guest answered about";
  }
}

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const done = (await searchParams).view === "done";
  const [items, tz] = await Promise.all([orNotFound(team().inbox.list(session, done)), timeZone()]);
  return (
    <div className="page">
      <header className="bar">
        <h1>Inbox</h1>
        <nav aria-label="Inbox views" className="tabs">
          <Link href="/inbox" aria-current={done ? undefined : "page"}>
            Waiting
          </Link>
          <Link href="/inbox?view=done" aria-current={done ? "page" : undefined}>
            Done
          </Link>
        </nav>
        {!done && items.length > 1 && (
          <ActionButton action={setDone.bind(null, items.map((n) => n.id), true)} className="push">
            Mark all {items.length} done
          </ActionButton>
        )}
      </header>
      {items.length === 0 ? (
        <div className="empty">
          <p>{done ? "Nothing here yet. Things you mark done are kept here." : "All clear. Mentions, assignments, replies, direct messages and mail for you arrive here."}</p>
        </div>
      ) : (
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
      )}
    </div>
  );
}
