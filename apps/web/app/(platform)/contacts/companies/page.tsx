import { CONTACT_STAGE_LABEL } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { createCompany, createCompanyAt } from "./actions";
import { CompanyFields } from "./fields";

export const metadata: Metadata = { title: "Companies" };

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { q, new: adding } = await searchParams;
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const [rows, suggestions] = await Promise.all([orNotFound(team().companies.list(session, { q })), canEdit && !q ? team().companies.suggestions(session) : []]);
  return (
    <div className="page">
      <p className="crumb">
        <Link href="/contacts" data-hotkey="u">
          Contacts
        </Link>
      </p>
      <header className="bar">
        <h1>Companies</h1>
        <form action="/contacts/companies" role="search" className="push">
          <input type="search" name="q" defaultValue={q} placeholder="Name or domain" aria-label="Search companies" />
        </form>
      </header>
      {canEdit && (
        <details className="edit" open={adding === "1"} key={adding}>
          <summary>New company</summary>
          <ActionForm action={createCompany} className="fields">
            <CompanyFields />
            <button className="button--primary">Add company</button>
          </ActionForm>
        </details>
      )}
      {rows.length === 0 ? (
        <div className="empty">
          <p>{q ? "No company matches that." : "No companies yet. Add one with the domain of its email addresses, and its people, mail and files come together by themselves."}</p>
        </div>
      ) : (
        <ul className="rows">
          {rows.map((c) => (
            <li key={c.id} data-row className="row">
              <Link href={`/contacts/companies/${c.id}`} className="row__main">
                <span className="row__line">
                  <strong>{c.name}</strong>
                </span>
                {c.domain && <span className="row__sub">{c.domain}</span>}
              </Link>
              <span className="kind">{CONTACT_STAGE_LABEL[c.stage]}</span>
              <span className="row__who">{c.ownerName ?? "Nobody"}</span>
            </li>
          ))}
        </ul>
      )}
      {suggestions.length > 0 && (
        <section className="block" aria-labelledby="suggested-h">
          <h2 id="suggested-h">From your contacts</h2>
          <ul className="rows">
            {suggestions.map((x) => (
              <li key={x.domain} className="row">
                <span className="row__main">
                  <span className="row__line">{x.name}</span>
                  <span className="row__sub">
                    {x.name !== x.domain && `${x.domain} · `}
                    {x.people === 1 ? "1 contact" : `${x.people} contacts`}
                  </span>
                </span>
                <ActionButton action={createCompanyAt.bind(null, x.name, x.domain)} aria-label={`Add ${x.name} as a company`}>
                  Add
                </ActionButton>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
