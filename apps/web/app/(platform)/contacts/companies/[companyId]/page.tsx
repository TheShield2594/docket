import { CONTACT_STAGE_LABEL, CONTACT_STAGES } from "@platform/team/model";
import type { Metadata } from "next";
import { AroundLinks, AroundRecords } from "@/components/around";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { Mute } from "@/components/mute";
import { Discussion, PeopleOptions } from "@/components/record";
import { Rich } from "@/components/rich";
import { Seen } from "@/components/shell";
import { Timeline, timelineAsked } from "@/components/timeline";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../../inbox/actions";
import { commentOnCompany, deleteCompany, updateCompany } from "../actions";
import { Fact, ownFacts, Tags } from "../../facts";
import { FollowUp } from "../../follow-up";
import { CompanyFields } from "../fields";

type Props = { params: Promise<{ companyId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: await orNotFound(team().companies.name(await requireSession(), (await params).companyId)) };
}

export default async function CompanyPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { companyId: id } = await params;
  const asked = timelineAsked(await searchParams);
  const [{ company: c, people, history, around }, fields, tags, databases, tz] = await Promise.all([orNotFound(team().companies.get(session, id, { mail: asked.most })), team().crm.fields(session, "company"), team().crm.tags(session, "company"), team().databases.linkable(session), timeZone()]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const version = c.updatedAt.getTime();
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "company", id }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/contacts/companies" data-hotkey="u">
          Companies
        </Link>
      </p>
      <header className="bar">
        <h1>{c.name}</h1>
        {canEdit && (
          <Link className="button push" href={`/tasks/new?from=company:${id}&title=${encodeURIComponent(`Follow up with ${c.name}`)}`}>
            Add a task
          </Link>
        )}
      </header>
      <div className="record">
        <div className="record__main">
          <dl className="facts">
            {c.domain && <Fact name="Domain">{c.domain}</Fact>}
            {ownFacts(fields, c.custom)}
          </dl>
          <Tags tags={c.tags} home="/contacts/companies" />
          {c.about && <Rich text={c.about} />}
          {canEdit && (
            <details className="edit">
              <summary>Edit details</summary>
              <ActionForm action={updateCompany.bind(null, id)} className="fields" key={version}>
                <CompanyFields value={c} fields={fields} tags={tags} />
                <button>Save</button>
              </ActionForm>
            </details>
          )}
          <section aria-labelledby="people-h">
            <h2 id="people-h">People</h2>
            {people.length === 0 ? (
              <p className="note">{c.domain ? `No contacts with an address at ${c.domain}, or with this company's name.` : "No contacts with this company's name. Add its domain to find them by address."}</p>
            ) : (
              <ul className="rows">
                {people.map((p) => (
                  <li key={p.id} className="row" data-row>
                    <Link href={`/contacts/${p.id}`} className="row__main">
                      <span className="row__line">{p.name}</span>
                      <span className="row__sub">{[p.role, p.email].filter(Boolean).join(" · ")}</span>
                    </Link>
                    <span className="kind">{CONTACT_STAGE_LABEL[p.stage]}</span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <AroundRecords around={around} about={{ kind: "company", id }} databases={databases} canEdit={canEdit} />
          <Timeline around={around} asked={asked} tz={tz} href={`/contacts/companies/${id}`} none="Nothing with anyone here yet that you can see." />
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={canEdit} members={members} comment={commentOnCompany.bind(null, id)} />
        </div>
        <aside className="record__side" aria-label="Details">
          <ActionForm action={updateCompany.bind(null, id)} auto className="fields block" key={version}>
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
          <FollowUp kind="company" id={id} on={c.followUpOn} hasOwner={!!c.ownerId} tz={tz} canEdit={canEdit} />
          <AroundLinks around={around} />
          <Mute session={session} about={{ kind: "company", id }} />
          {(role === "admin" || (canEdit && c.createdBy === session.user.id)) && (
            <ActionButton action={deleteCompany.bind(null, id)} className="quiet danger" confirm="Delete this company and its discussion? Its contacts and mail stay where they are.">
              Delete company
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
