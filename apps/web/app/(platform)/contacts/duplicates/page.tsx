import type { Metadata } from "next";
import Link from "@/components/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";

export const metadata: Metadata = { title: "Duplicate contacts" };
const MOST = 100;

export default async function DuplicatesPage() {
  const session = await requireSession();
  const pairs = await orNotFound(team().contacts.duplicates(session));
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return (
    <div className="page">
      <p className="crumb">
        <Link href="/contacts" data-hotkey="u">
          Contacts
        </Link>
      </p>
      <h1>Probably the same person</h1>
      {pairs.length === 0 ? (
        <div className="empty">
          <p>No two contacts look like the same person.</p>
        </div>
      ) : (
        <ul className="rows">
          {pairs.slice(0, MOST).map(({ a, b, why }) => (
            <li key={a.id + b.id} data-row className="row">
              <span className="row__main">
                <span className="row__line">
                  <Link href={`/contacts/${a.id}`}>{a.name}</Link> and <Link href={`/contacts/${b.id}`}>{b.name}</Link>
                </span>
                <span className="row__sub">{why.join(" · ")}</span>
              </span>
              {canEdit && (
                <Link className="button" href={`/contacts/merge?keep=${a.id}&other=${b.id}`}>
                  Merge…
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
      {pairs.length > MOST && <p className="note">Showing the {MOST} most alike of {pairs.length}.</p>}
    </div>
  );
}
