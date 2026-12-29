import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import { emailsOf, phonesOf } from "@platform/team/server";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import Link from "@/components/link";
import { AroundLinks, AroundRecords } from "@/components/around";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { Discussion, PeopleOptions } from "@/components/record";
import { Rich } from "@/components/rich";
import { Seen } from "@/components/shell";
import { Timeline, timelineAsked } from "@/components/timeline";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { commentOnContact, deleteContact, updateContact } from "../actions";
import { createCompanyAt } from "../companies/actions";
import { Fact, Out, ownFacts, Tags } from "../facts";
import { ContactFields } from "../fields";
import { FollowUp } from "../follow-up";

type Props = { params: Promise<{ contactId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().contacts.get(await requireSession(), (await params).contactId))).contact.name };
}

export default async function ContactPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { contactId: id } = await params;
  const asked = timelineAsked(await searchParams);
  const { contact: c, history } = await orNotFound(team().contacts.get(session, id));
  // It has been merged into another one.
  if (c.id !== id) redirect(`/contacts/${c.id}`);
  const [{ company, around, suggested }, fields, tags, twins, databases, tz] = await Promise.all([
    orNotFound(team().companies.aroundContact(session, id, { mail: asked.most })),
    team().crm.fields(session, "contact"),
    team().crm.tags(session, "contact"),
    team().contacts.duplicates(session, id),
    team().databases.linkable(session),
    timeZone(),
  ]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const version = c.updatedAt.getTime();
  const [emails, phones] = [emailsOf(c), phonesOf(c)];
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
            {c.role && <Fact name="Role">{c.role}</Fact>}
            {emails.length > 0 && (
              <Fact name="Email">
                {emails.map((e) => (
                  <span key={e} className="facts__one">{canEdit ? <Link href={`/mail/new?to=${encodeURIComponent(e)}`}>{e}</Link> : e}</span>
                ))}
              </Fact>
            )}
            {phones.length > 0 && (
              <Fact name="Phone">
                {phones.map((p) => (
                  <span key={p} className="facts__one">
                    <a href={`tel:${p.replace(/[^\d+*#,;]/g, "")}`}>{p}</a>
                  </span>
                ))}
              </Fact>
            )}
            {c.website && (
              <Fact name="Website">
                <Out href={c.website} />
              </Fact>
            )}
            {c.social.length > 0 && (
              <Fact name="Links">
                {c.social.map((l) => (
                  <span key={l} className="facts__one">
                    <Out href={l} />
                  </span>
                ))}
              </Fact>
            )}
            {ownFacts(fields, c.custom)}
          </dl>
          <Tags tags={c.tags} home="/contacts" />
          {twins.length > 0 && (
            <section className="block" aria-labelledby="twins-h">
              <h2 id="twins-h">{twins.length === 1 ? "Probably the same person" : "Probably the same people"}</h2>
              <ul className="rows">
                {twins.map((t) => (
                  <li key={t.b.id} className="row">
                    <Link href={`/contacts/${t.b.id}`} className="row__main">
                      <span className="row__line">{t.b.name}</span>
                      <span className="row__sub">{t.why.join(" · ")}</span>
                    </Link>
                    {canEdit && <Link href={`/contacts/merge?keep=${id}&other=${t.b.id}`}>Merge…</Link>}
                  </li>
                ))}
              </ul>
            </section>
          )}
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
                <ContactFields value={{ ...c, emails, phones }} fields={fields} tags={tags} />
                <button>Save</button>
              </ActionForm>
            </details>
          )}
          <AroundRecords around={around} about={{ kind: "contact", id }} databases={databases} canEdit={canEdit} />
          <Timeline around={around} asked={asked} tz={tz} href={`/contacts/${id}`} none={emails.length ? "Nothing yet that you can see. Mail with them, meetings, tasks, notes, messages and files that link here come together by themselves." : "Add an email address to see mail with them here."} />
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
          <FollowUp kind="contact" id={id} on={c.followUpOn} hasOwner={!!c.ownerId} tz={tz} canEdit={canEdit} />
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
