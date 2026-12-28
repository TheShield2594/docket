import type { Metadata } from "next";
import { ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { createDatabase } from "./actions";
import { ImportCsv } from "./import";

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
      {canEdit && (
        <div className="quick">
          <ActionForm action={createDatabase} className="quick">
            <input name="name" required maxLength={80} placeholder="New database, such as Suppliers" aria-label="Name of the new database" autoComplete="off" />
            <button>Create</button>
          </ActionForm>
          <ImportCsv />
        </div>
      )}
      {all.length === 0 ? (
        <div className="empty">
          <p>No databases yet. Make one for anything that isn&apos;t a task or a contact: suppliers, equipment, decisions. To collect answers from people outside, make a form.</p>
        </div>
      ) : (
        <ul className="rows">
          {all.map((d) => (
            <li key={d.id} data-row className="row">
              <Link href={`/databases/${d.id}`} className="row__main">
                <span className="row__line">
                  {d.name} {d.everyone === "none" && <span className="kind">private</span>}
                </span>
              </Link>
              <span className="count">{d.count === 1 ? "1 row" : `${d.count.toLocaleString("en-GB")} rows`}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
