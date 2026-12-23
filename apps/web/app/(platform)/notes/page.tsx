import { plainText } from "@platform/team/text";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { createNote } from "./actions";

export const metadata: Metadata = { title: "Notes" };

export default async function NotesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { q, new: adding } = await searchParams;
  const [notes, tz] = await Promise.all([orNotFound(team().notes.list(session, q)), timeZone()]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return (
    <div className="page">
      <header className="bar">
        <h1>Notes</h1>
        <form action="/notes" role="search" className="push">
          <input type="search" name="q" defaultValue={q} placeholder="Search notes" aria-label="Search notes" />
        </form>
      </header>
      {canEdit && (
        <ActionForm action={createNote} className="quick" aria-label="Start a note">
          <input name="title" required maxLength={200} placeholder="Start a note…" aria-label="Title" autoComplete="off" autoFocus={adding === "1"} key={adding} />
          <label className="check">
            <input type="checkbox" name="private" /> Only me
          </label>
          <button>Start</button>
        </ActionForm>
      )}
      {notes.length === 0 ? (
        <div className="empty">
          <p>{q ? "No notes match that." : "No notes yet. Everyone in a note can write at the same time."}</p>
        </div>
      ) : (
        <ul className="rows">
          {notes.map((n) => (
            <li key={n.id} data-row className="row">
              <Link href={`/notes/${n.id}`} className="row__main">
                <span className="row__line">
                  <strong>{n.title}</strong>
                </span>
                <span className="row__sub">{plainText(n.start) || "Empty"}</span>
              </Link>
              {n.isPrivate && <span className="kind">{n.createdBy !== session.user.id ? "shared with you" : n.isShared ? "shared in chat" : "only you"}</span>}
              <span className="row__who">{n.updatedByName}</span>
              <time dateTime={n.updatedAt.toISOString()} title={fullDate(n.updatedAt, tz)}>
                {brief(n.updatedAt, tz)}
              </time>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
