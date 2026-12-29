import { crmViewFrom, crmViewQuery, isNarrowed } from "@platform/team/crm";
import { CONTACT_STAGE_LABEL } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { dayLabel, dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { CrmChooser, CrmFilters } from "../tools";
import { createCompany, createCompanyAt } from "./actions";
import { CompanyFields } from "./fields";

export const metadata: Metadata = { title: "Companies" };

export default async function CompaniesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const params = await searchParams;
  const adding = params.new;
  const view = crmViewFrom(params);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const tz = await timeZone();
  const [{ rows, total, fields }, tags, views, suggestions] = await Promise.all([orNotFound(team().companies.browse(session, view, { tz })), team().crm.tags(session, "company"), team().crm.views(session, "company"), canEdit && !isNarrowed(view) ? team().companies.suggestions(session) : []]);
  const people = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
  const found = views.find((v) => v.id === params.view);
  const saved = found && { id: found.id, name: found.name, config: found.config, canRemove: role === "admin" || found.createdBy === session.user.id };
  const today = dayOf(new Date(), tz);
  return (
    <div className="page">
      <p className="crumb">
        <Link href="/contacts" data-hotkey="u">
          Contacts
        </Link>
      </p>
      <header className="bar">
        <h1>Companies</h1>
        {canEdit && (
          <Link className="button push" href="/contacts/fields?of=company">
            Fields
          </Link>
        )}
      </header>
      {views.length > 0 && (
        <nav aria-label="Views" className="tabs tabs--small">
          <Link href="/contacts/companies" aria-current={!saved && !isNarrowed(view) ? "page" : undefined}>
            All
          </Link>
          {views.map((v) => (
            <Link key={v.id} href={`/contacts/companies?${crmViewQuery(v.config, v.id)}`} aria-current={v.id === saved?.id ? "page" : undefined}>
              {v.name}
            </Link>
          ))}
        </nav>
      )}
      {canEdit && (
        <details className="edit" open={adding === "1"} key={adding}>
          <summary>New company</summary>
          <ActionForm action={createCompany} className="fields">
            <CompanyFields fields={fields} tags={tags} />
            <button className="button--primary">Add company</button>
          </ActionForm>
        </details>
      )}
      <CrmFilters kind="company" home="/contacts/companies" view={view} saved={saved} fields={fields} tags={tags} people={people} canEdit={canEdit} placeholder="Name or domain" />
      {rows.length === 0 ? (
        <div className="empty">
          <p>{isNarrowed(view) ? "No company matches that." : "No companies yet. Add one with the domain of its email addresses, and its people, mail and files come together by themselves."}</p>
        </div>
      ) : (
        <CrmChooser kind="company" items={rows.map((c) => c.id)} tags={tags} people={people} canEdit={canEdit}>
        <ul className="rows">
          {rows.map((c) => (
            <li key={c.id} data-row className="row">
              <label className="row__pick">
                <input type="checkbox" name="item" value={c.id} aria-label={`Choose ${c.name}`} />
              </label>
              <Link href={`/contacts/companies/${c.id}`} className="row__main">
                <span className="row__line">
                  <strong>{c.name}</strong>
                </span>
                {c.domain && <span className="row__sub">{c.domain}</span>}
              </Link>
              {c.tags.slice(0, 3).map((t) => (
                <span key={t} className="kind hide-s">
                  {t}
                </span>
              ))}
              {c.followUpOn && <span className={c.followUpOn <= today ? "row__due is-late" : "row__due"}>Follow up {dayLabel(c.followUpOn)}</span>}
              <span className="kind">{CONTACT_STAGE_LABEL[c.stage]}</span>
              <span className="row__who">{c.ownerName ?? "Nobody"}</span>
            </li>
          ))}
        </ul>
        </CrmChooser>
      )}
      {total > rows.length && <p className="note">Showing {rows.length} of {total}. Narrow it down to see the others.</p>}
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
