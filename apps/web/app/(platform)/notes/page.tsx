import { plainText } from "@platform/team/text";
import type { Metadata } from "next";
import { ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { createNote } from "./actions";

export const metadata: Metadata = { title: "Notes" };

type Doc = Awaited<ReturnType<ReturnType<typeof team>["notes"]["list"]>>[number];

export default async function NotesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { q, new: adding } = await searchParams;
  const [docs, templates, tz] = await Promise.all([orNotFound(team().notes.list(session, q)), team().notes.templates(session), timeZone()]);
  const clock = await hourClock();
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const me = session.user.id;
  const searching = !!q?.trim();
  // A search shows what it found, wherever that is. Otherwise notes are listed inside the ones they're in.
  const listed = new Set(docs.flatMap((n) => (n.isTemplate ? [] : [n.id])));
  const inside = new Map<string | null, Doc[]>();
  for (const n of docs) {
    if (n.isTemplate) continue;
    const at = !searching && n.parentId && listed.has(n.parentId) ? n.parentId : null;
    inside.set(at, [...(inside.get(at) ?? []), n]);
  }
  const notes = inside.get(null) ?? [];
  const forms = docs.filter((n) => n.isTemplate);

  const list = (some: Doc[]) => (
    <ul className="rows">
      {some.map((n) => {
        const kids = inside.get(n.id) ?? [];
        return (
          <li key={n.id}>
            <div data-row className="row">
              <Link href={`/notes/${n.id}`} className="row__main">
                <span className="row__line">
                  <strong>
                    {n.icon && `${n.icon} `}
                    {n.title}
                  </strong>
                </span>
                <span className="row__sub">{plainText(n.start) || "Empty"}</span>
              </Link>
              {n.isPrivate && <span className="kind">{n.createdBy !== me ? "shared with you" : n.isShared ? "shared in chat" : "only you"}</span>}
              <span className="row__who">{n.updatedByName}</span>
              <time dateTime={n.updatedAt.toISOString()} title={fullDate(n.updatedAt, tz, clock)}>
                {brief(n.updatedAt, tz, clock)}
              </time>
            </div>
            {kids.length > 0 && (
              <details className="inside">
                <summary aria-label={`${kids.length === 1 ? "1 note" : `${kids.length} notes`} inside ${n.title}`}>{kids.length === 1 ? "1 note" : `${kids.length} notes`} inside</summary>
                {list(kids)}
              </details>
            )}
          </li>
        );
      })}
    </ul>
  );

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
          {templates.length > 0 && (
            <select name="template" aria-label="Start from" defaultValue="">
              <option value="">Empty</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          )}
          <label className="check">
            <input type="checkbox" name="private" /> Only me
          </label>
          <button>Start</button>
        </ActionForm>
      )}
      {notes.length > 0
        ? list(notes)
        : forms.length === 0 && (
            <div className="empty">
              <p>{searching ? "No notes match that." : "No notes yet. Everyone in a note can write at the same time."}</p>
            </div>
          )}
      {forms.length > 0 && (
        <section className="under-list" aria-labelledby="templates-h">
          <h2 id="templates-h">Templates</h2>
          {list(forms)}
        </section>
      )}
    </div>
  );
}
