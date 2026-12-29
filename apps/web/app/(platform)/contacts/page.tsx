import { crmViewFrom, crmViewQuery, sameCrmView, isNarrowed, cleanCrmView } from "@platform/team/crm";
import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { dayLabel, dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { createContact } from "./actions";
import { ContactFields } from "./fields";
import { CrmChooser, CrmFilters } from "./tools";

export const metadata: Metadata = { title: "Contacts" };

export default async function ContactsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const params = await searchParams;
  const view = crmViewFrom(params);
  const tz = await timeZone();
  const [{ rows, total, all, stages, fields }, tags, views] = await Promise.all([orNotFound(team().contacts.browse(session, view, { tz })), team().crm.tags(session, "contact"), team().crm.views(session, "contact")]);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const people = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
  const found = views.find((v) => v.id === params.view);
  const saved = found && { id: found.id, name: found.name, config: found.config, canRemove: role === "admin" || found.createdBy === session.user.id };
  const href = (stage?: (typeof CONTACT_STAGES)[number]) => `/contacts?${crmViewQuery({ ...view, stage }, saved?.id)}`;
  const today = dayOf(new Date(), tz);
  const adding = params.new;
  return (
    <div className="page">
      <header className="bar">
        <h1>Contacts</h1>
        <nav aria-label="Stages" className="tabs">
          <Link href={href()} aria-current={view.stage ? undefined : "page"}>
            All <span className="count">{all}</span>
          </Link>
          {CONTACT_STAGES.map((s) => (
            <Link key={s} href={href(s)} aria-current={view.stage === s ? "page" : undefined}>
              {CONTACT_STAGE_LABEL[s]} <span className="count">{stages[s]}</span>
            </Link>
          ))}
        </nav>
        <Link className="button push" href="/contacts/companies">
          Companies
        </Link>
      </header>
      {views.length > 0 && (
        <nav aria-label="Views" className="tabs tabs--small">
          <Link href="/contacts" aria-current={!saved && sameCrmView(view, cleanCrmView({})) ? "page" : undefined}>
            Everyone
          </Link>
          {views.map((v) => (
            <Link key={v.id} href={`/contacts?${crmViewQuery(v.config, v.id)}`} aria-current={v.id === saved?.id ? "page" : undefined}>
              {v.name}
            </Link>
          ))}
        </nav>
      )}
      {canEdit && (
        <details className="edit" open={adding === "1"} key={adding}>
          <summary>New contact</summary>
          <ActionForm action={createContact} className="fields">
            <ContactFields fields={fields} tags={tags} />
            <button className="button--primary">Add contact</button>
          </ActionForm>
        </details>
      )}
      <p className="inline">
        {canEdit && <Link href="/contacts/import">Import</Link>}
        <a href={`/api/contacts/export?format=csv&${crmViewQuery(view)}`} download>
          Export CSV
        </a>
        <a href={`/api/contacts/export?format=vcf&${crmViewQuery(view)}`} download>
          Export vCard
        </a>
        <Link href="/contacts/duplicates">Duplicates</Link>
        {canEdit && <Link href="/contacts/fields">Fields</Link>}
      </p>
      <CrmFilters kind="contact" home="/contacts" view={view} saved={saved} fields={fields} tags={tags} people={people} canEdit={canEdit} placeholder="Name, email, phone or company" />
      {rows.length === 0 ? (
        <div className="empty">
          <p>{isNarrowed(view) ? "Nobody matches here." : "No contacts yet. Add someone here, from a mail they sent you, or from a file."}</p>
        </div>
      ) : (
        <CrmChooser kind="contact" items={rows.map((c) => c.id)} tags={tags} people={people} canEdit={canEdit}>
          <ul className="rows">
            {rows.map((c) => (
              <li key={c.id} data-row className="row">
                <label className="row__pick">
                  <input type="checkbox" name="item" value={c.id} aria-label={`Choose ${c.name}`} />
                </label>
                <Link href={`/contacts/${c.id}`} className="row__main">
                  <span className="row__line">
                    <strong>{c.name}</strong>
                    {c.company && ` · ${c.company}`}
                  </span>
                  <span className="row__sub">{[c.role, c.email].filter(Boolean).join(" · ")}</span>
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
    </div>
  );
}
