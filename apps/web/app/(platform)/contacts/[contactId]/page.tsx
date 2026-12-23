import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { Discussion, Linked, PeopleOptions } from "@/components/record";
import { Rich } from "@/components/rich";
import { Seen } from "@/components/shell";
import { brief } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../inbox/actions";
import { commentOnContact, deleteContact, updateContact } from "../actions";
import { ContactFields } from "../fields";

type Props = { params: Promise<{ contactId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().contacts.get(await requireSession(), (await params).contactId))).contact.name };
}

export default async function ContactPage({ params }: Props) {
  const session = await requireSession();
  const { contactId: id } = await params;
  const [{ contact: c, history, linked }, tz] = await Promise.all([orNotFound(team().contacts.get(session, id)), timeZone()]);
  const threads = c.email ? await team().mail.withAddress(session, c.email) : [];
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
            {[["Company", c.company], ["Role", c.role], ["Email", c.email], ["Phone", c.phone]].map(([k, v]) =>
              v ? (
                <div key={k}>
                  <dt>{k}</dt>
                  <dd>{v}</dd>
                </div>
              ) : null,
            )}
          </dl>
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
          <section aria-labelledby="mail-h">
            <h2 id="mail-h">Mail</h2>
            {threads.length === 0 ? (
              <p className="note">{c.email ? "No mail with this address in the mailboxes you can see." : "Add an email address to see mail with them here."}</p>
            ) : (
              <ul className="rows">
                {threads.map((t) => (
                  <li key={t.id} className="row" data-row>
                    <Link href={`/mail/${t.id}`} className="row__main">
                      <span className="row__line">{t.subject}</span>
                      <span className="row__sub">{t.snippet}</span>
                    </Link>
                    <time dateTime={t.lastAt.toISOString()}>{brief(t.lastAt, tz)}</time>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <Discussion items={history} tz={tz} members={members} comment={commentOnContact.bind(null, id)} />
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
          <Linked items={linked} />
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
