import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { createContact } from "./actions";
import { ContactFields } from "./fields";

export const metadata: Metadata = { title: "Contacts" };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { stage: wanted, q, new: adding } = await searchParams;
  const stage = CONTACT_STAGES.find((s) => s === wanted);
  const all = await orNotFound(team().contacts.list(session, { q }));
  const rows = stage ? all.filter((c) => c.stage === stage) : all;
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const href = (s?: string) => `/contacts?${new URLSearchParams({ ...(s ? { stage: s } : {}), ...(q ? { q } : {}) })}`;
  return (
    <div className="page">
      <header className="bar">
        <h1>Contacts</h1>
        <nav aria-label="Stages" className="tabs">
          <Link href={href()} aria-current={stage ? undefined : "page"}>
            All <span className="count">{all.length}</span>
          </Link>
          {CONTACT_STAGES.map((s) => (
            <Link key={s} href={href(s)} aria-current={stage === s ? "page" : undefined}>
              {CONTACT_STAGE_LABEL[s]} <span className="count">{all.filter((c) => c.stage === s).length}</span>
            </Link>
          ))}
        </nav>
        <Link className="button" href="/contacts/companies">
          Companies
        </Link>
        <form action="/contacts" role="search" className="push">
          {stage && <input type="hidden" name="stage" value={stage} />}
          <input type="search" name="q" defaultValue={q} placeholder="Name, email or company" aria-label="Search contacts" />
        </form>
      </header>
      {canEdit && (
        <details className="edit" open={adding === "1"} key={adding}>
          <summary>New contact</summary>
          <ActionForm action={createContact} className="fields">
            <ContactFields />
            <button className="button--primary">Add contact</button>
          </ActionForm>
        </details>
      )}
      {rows.length === 0 ? (
        <div className="empty">
          <p>{q || stage ? "Nobody matches here." : "No contacts yet. Add someone here, or from a mail they sent you."}</p>
        </div>
      ) : (
        <ul className="rows">
          {rows.map((c) => (
            <li key={c.id} data-row className="row">
              <Link href={`/contacts/${c.id}`} className="row__main">
                <span className="row__line">
                  <strong>{c.name}</strong>
                  {c.company && ` · ${c.company}`}
                </span>
                <span className="row__sub">{[c.role, c.email].filter(Boolean).join(" · ")}</span>
              </Link>
              <span className="kind">{CONTACT_STAGE_LABEL[c.stage]}</span>
              <span className="row__who">{c.ownerName ?? "Nobody"}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
