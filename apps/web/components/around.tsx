import type { Around, Pointer } from "@platform/team/server";
import { addRecord, startDeals } from "@/app/(platform)/contacts/companies/actions";
import { ActionButton, ActionForm } from "./forms";
import Link from "./link";
import { Linked } from "./record";

/** Deals, and rows of any other database that link here. */
export function AroundRecords({ around, about, databases, canEdit }: { around: Around; about: Pointer; databases: { id: string; name: string }[]; canEdit: boolean }) {
  const hasDeals = databases.some((d) => d.name.toLowerCase() === "deals");
  return (
    <section aria-labelledby="records-h">
      <h2 id="records-h">Deals and records</h2>
      {around.records.length === 0 ? (
        <p className="note">None yet. Rows show here from any database with a field that links to a contact or company.</p>
      ) : (
        <ul className="rows">
          {around.records.map((r) => (
            <li key={r.id} className="row" data-row>
              <Link href={`/databases/${r.database.id}/${r.id}`} className="row__main">
                <span className="row__line">{r.title}</span>
                <span className="row__sub">{r.facts.map((f) => `${f.name}: ${f.value}`).join(" · ")}</span>
              </Link>
              <span className="kind">{r.database.name}</span>
            </li>
          ))}
        </ul>
      )}
      {canEdit && databases.length > 0 && (
        <details className="edit">
          <summary>Add one</summary>
          <ActionForm action={addRecord.bind(null, about)} className="fields" reset>
            <label>
              Name
              <input name="name" required maxLength={200} autoComplete="off" />
            </label>
            <label>
              In
              <select name="database" defaultValue={databases.find((d) => d.name.toLowerCase() === "deals")?.id}>
                {databases.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
            <button className="button--primary">Add</button>
          </ActionForm>
        </details>
      )}
      {canEdit && !hasDeals && (
        <p className="inline">
          <ActionButton action={startDeals}>Start a database for deals</ActionButton>
          <span className="note">With stages, values and dates. You can change its fields.</span>
        </p>
      )}
    </section>
  );
}

/** Tasks, files, messages and whatever else is linked to these people or their mail. */
export function AroundLinks({ around }: { around: Around }) {
  return (
    <>
      <Linked id="tasks" title="Tasks" items={around.tasks} empty={null} />
      <Linked id="files" title="Files" items={around.files} empty={null}>
        {around.attachments.length > 0 && (
          <>
            <h3>From mail</h3>
            <ul className="linked">
              {around.attachments.map((a) => (
                <li key={a.id} className="linked__plain">
                  <a href={`/api/mail/attachments/${a.id}`} download>
                    {a.name}
                  </a>
                  <Link href={`/mail/${a.threadId}`} aria-label={`Mail with ${a.name}`}>
                    Mail
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Linked>
      <Linked id="chat" title="Chat" items={around.messages} empty={null} />
      <Linked items={around.others} />
    </>
  );
}
