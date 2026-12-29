import type { Metadata } from "next";
import Link from "@/components/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { NewDatabase } from "./new-database";

export const metadata: Metadata = { title: "Databases" };

export default async function DatabasesPage() {
  const session = await requireSession();
  const all = await orNotFound(team().databases.list(session));
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return (
    <div className="page">
      <header className="bar">
        <h1>Databases</h1>
      </header>
      {canEdit && <NewDatabase />}
      {all.length === 0 ? (
        <div className="empty">
          <p>No databases yet. Make one for anything that isn&apos;t a task or a contact: suppliers, equipment, decisions. To collect answers from people outside, make a form.</p>
        </div>
      ) : (
        <ul className="rows">
          {all.map((d) => (
            <li key={d.id} data-row className="row">
              <Link href={`/databases/${d.id}`} className="row__main">
                <span className="row__line">{d.name}</span>
              </Link>
              {d.isPrivate && <span className="kind">{d.createdBy !== session.user.id ? "shared with you" : d.isShared ? "private, shared" : "only you"}</span>}
              <span className="count">{d.count === 1 ? "1 row" : `${d.count.toLocaleString("en-GB")} rows`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
