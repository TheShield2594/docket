import { kindLabel, TRASH_DAYS } from "@platform/team/model";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/forms";
import { brief, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { erase, putBack } from "./actions";

export const metadata: Metadata = { title: "Trash" };

export default async function TrashPage() {
  const session = await requireSession();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "viewer") notFound();
  const [items, tz] = await Promise.all([orNotFound(team().trash.list(session)), timeZone()]);
  return (
    <div className="page">
      <header className="bar">
        <h1>Trash</h1>
      </header>
      <p className="note">Deleted notes, canvases, databases and rows that you can put back. After {TRASH_DAYS} days they&apos;re gone for good.</p>
      {items.length === 0 ? (
        <div className="empty">
          <p>The trash is empty.</p>
        </div>
      ) : (
        <ul className="rows">
          {items.map((t) => (
            <li key={t.id} className="row">
              <span className="kind">{kindLabel(t.kind)}</span>
              <span className="row__main">
                <span className="row__line">
                  <strong>{t.title}</strong>
                </span>
                {(t.where || t.along > 0) && <span className="row__sub">{t.where ? `In ${t.where}` : `With ${t.along === 1 ? "1 note" : `${t.along} notes`} inside it`}</span>}
              </span>
              {t.isPrivate && <span className="kind">private</span>}
              <span className="row__who">{t.deletedByName}</span>
              <time dateTime={t.deletedAt.toISOString()} title={`Deleted ${fullDate(t.deletedAt, tz)}`}>
                {brief(t.deletedAt, tz)}
              </time>
              <ActionButton action={putBack.bind(null, t.kind, t.id)} aria-label={`Put back ${t.title}`}>
                Put back
              </ActionButton>
              <ActionButton action={erase.bind(null, t.kind, t.id)} className="quiet danger" aria-label={`Delete ${t.title} for good`} confirm={`Delete “${t.title}”${t.along ? " and the notes inside it that are yours to delete" : t.kind === "database" ? " with all its rows and their discussions" : ""} for good? This can't be undone.`}>
                Delete for good
              </ActionButton>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
