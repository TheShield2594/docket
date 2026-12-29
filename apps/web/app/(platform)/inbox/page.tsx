import { INBOX_SOURCE_LABEL as SHOW_LABEL } from "@platform/team/notices";
import { INBOX_SHOW, type InboxShow } from "@platform/team/server";
import type { Metadata } from "next";
import Link from "@/components/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { InboxList } from "./list";

export const metadata: Metadata = { title: "Inbox" };

type View = "all" | "unread" | "snoozed" | "done";
const VIEWS: { id: View; label: string }[] = [
  { id: "all", label: "All" },
  { id: "unread", label: "Unread" },
  { id: "snoozed", label: "Snoozed" },
  { id: "done", label: "Done" },
];

export default async function InboxPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const view: View = p.view === "unread" || p.view === "snoozed" || p.view === "done" ? p.view : "all";
  const done = view === "done";
  const unread = view === "unread";
  const snoozed = view === "snoozed";
  const show = p.show && Object.hasOwn(INBOX_SHOW, p.show) ? (p.show as InboxShow) : undefined;
  const q = p.q?.trim() || undefined;
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const [items, tz] = await Promise.all([orNotFound(team().inbox.list(session, { done, unread, snoozed, show, q })), timeZone()]);
  const href = (change: { view?: View; show?: string | undefined }) => {
    const nextView = "view" in change ? change.view : view;
    const nextShow = "show" in change ? change.show : show;
    const to = new URLSearchParams(Object.entries({ view: nextView && nextView !== "all" ? nextView : undefined, show: nextShow, q }).flatMap(([k, v]) => (v ? [[k, v]] : [])));
    return to.size ? `/inbox?${to}` : "/inbox";
  };
  return (
    <div className="page">
      <header className="bar">
        <h1>Inbox</h1>
        <nav aria-label="Inbox views" className="tabs">
          {VIEWS.map((v) => (
            <Link key={v.id} href={href({ view: v.id })} aria-current={view === v.id ? "page" : undefined}>
              {v.label}
            </Link>
          ))}
        </nav>
        <div className="push inline">
          <form action="/inbox" role="search">
            {view !== "all" && <input type="hidden" name="view" value={view} />}
            {show && <input type="hidden" name="show" value={show} />}
            <input type="search" name="q" key={q} defaultValue={q} placeholder="Search the inbox" aria-label="Search the inbox" />
          </form>
          <Link className="button" href="/inbox/settings">
            Notifications
          </Link>
        </div>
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
      <InboxList
        items={items}
        tz={tz}
        now={new Date()}
        done={done}
        snoozed={snoozed}
        canEdit={canEdit}
        empty={
          q
            ? "Nothing here matches that."
            : show
              ? "Nothing of this kind here."
              : unread
                ? "Nothing unread."
                : snoozed
                  ? "Nothing snoozed. Snoozed notifications come back on their own."
                  : done
                    ? "Nothing here yet. Things you mark done are kept here."
                    : "All clear. Mentions, assignments, replies, direct messages and mail for you arrive here."
        }
      />
    </div>
  );
}
