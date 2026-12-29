import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import type { Metadata } from "next";
import Link from "@/components/link";
import { AroundLinks, AroundMail, AroundRecords, mailWanted } from "@/components/around";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { Discussion, PeopleOptions } from "@/components/record";
import { Rich } from "@/components/rich";
import { Seen } from "@/components/shell";
import { brief } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { commentOnContact, deleteContact, updateContact } from "../actions";
import { createCompanyAt } from "../companies/actions";
import { ContactFields } from "../fields";

type Props = { params: Promise<{ contactId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().contacts.get(await requireSession(), (await params).contactId))).contact.name };
}

export default async function ContactPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { contactId: id } = await params;
  const shown = mailWanted((await searchParams).mail);
  const [{ contact: c, history }, { company, around, suggested }, databases, tz] = await Promise.all([
    orNotFound(team().contacts.get(session, id)),
    orNotFound(team().companies.aroundContact(session, id, { mail: shown })),
    team().databases.linkable(session),
    timeZone(),
  ]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const version = c.updatedAt.getTime();
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "contact", id }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/contacts" data-hotkey="u">
          Contacts
        </Link>
      </p>
      <header className="bar">
        <h1>{c.name}</h1>
        {canEdit && c.email && (
          <Link className="button push" href={`/mail/new?to=${encodeURIComponent(c.email)}`}>
            Write to them
          </Link>
        )}
        {canEdit && (
          <Link className="button" href={`/tasks/new?from=contact:${id}&title=${encodeURIComponent(`Follow up with ${c.name}`)}`}>
            Add a task
          </Link>
        )}
      </header>
      <div className="record">
        <div className="record__main">
          <dl className="facts">
            {(company || c.company) && (
              <div>
                <dt>Company</dt>
                <dd>{company ? <Link href={`/contacts/companies/${company.id}`}>{company.name}</Link> : c.company}</dd>
              </div>
            )}
            {[["Role", c.role], ["Email", c.email], ["Phone", c.phone]].map(([k, v]) =>
              v ? (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ) : null,
            )}
          </dl>
          {canEdit && suggested && (
            <p>
              <ActionButton action={createCompanyAt.bind(null, c.company || suggested, suggested)}>Add {suggested} as a company</ActionButton>
            </p>
          )}
          {c.about && <Rich text={c.about} />}
          {canEdit && (
            <details className="edit">
              <summary>Edit details</summary>
              <ActionForm action={updateContact.bind(null, id)} className="fields" key={version}>
                <ContactFields value={c} />
                <button>Save</button>
              </ActionForm>
            </details>
          )}
          <AroundRecords around={around} about={{ kind: "contact", id }} databases={databases} canEdit={canEdit} />
          <AroundMail around={around} tz={tz} shown={shown} href={`/contacts/${id}`} none={c.email ? "No mail with this address in the mailboxes you can see." : "Add an email address to see mail with them here."} />
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={canEdit} members={members} comment={commentOnContact.bind(null, id)} />
        </div>
        <aside className="record__side" aria-label="Details">
          <ActionForm action={updateContact.bind(null, id)} auto className="fields block" key={version}>
            <fieldset disabled={!canEdit}>
              <legend className="sr-only">Details</legend>
              <label>
                Stage
                <select name="stage" defaultValue={c.stage}>
                  {CONTACT_STAGES.map((s) => (
                    <option key={s} value={s}>
                      {CONTACT_STAGE_LABEL[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Looked after by
                <select name="owner" defaultValue={c.ownerId ?? ""}>
                  <PeopleOptions members={members} />
                </select>
              </label>
            </fieldset>
          </ActionForm>
          <AroundLinks around={around} />
          <Mute session={session} about={{ kind: "contact", id }} />
          {(role === "admin" || (canEdit && c.createdBy === session.user.id)) && (
            <ActionButton action={deleteContact.bind(null, id)} className="quiet danger" confirm="Delete this contact and its discussion? Mail stays where it is.">
              Delete contact
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
