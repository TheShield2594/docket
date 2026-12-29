import { CRM_FIELD_TYPES, CRM_LIMITS, isCrmKind } from "@platform/team/crm";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { addCrmField, removeCrmField, updateCrmField } from "../crm-actions";

export const metadata: Metadata = { title: "Fields" };

export default async function FieldsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { of } = await searchParams;
  const kind = isCrmKind(of) ? of : "contact";
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "viewer") redirect("/contacts");
  const fields = await orNotFound(team().crm.fields(session, kind));
  return (
    <SettingsFrame current="/contacts/fields">
      <p className="crumb">
        <Link href={kind === "contact" ? "/contacts" : "/contacts/companies"} data-hotkey="u">
          {kind === "contact" ? "Contacts" : "Companies"}
        </Link>
      </p>
      <header className="bar">
        <h1>Fields</h1>
        <nav aria-label="Fields of" className="tabs">
          <Link href="/contacts/fields" aria-current={kind === "contact" ? "page" : undefined}>
            Contacts
          </Link>
          <Link href="/contacts/fields?of=company" aria-current={kind === "company" ? "page" : undefined}>
            Companies
          </Link>
        </nav>
      </header>
      <p className="note">Everyone in the workspace sees these on every {kind}, and can filter and sort by them.</p>
      {fields.map((f) => (
        <section key={f.id} className="block" aria-label={f.name}>
          <ActionForm action={updateCrmField.bind(null, f.id)} className="fields" key={f.name + f.options.join("\n")}>
            <label>
              Name
              <input name="name" required maxLength={60} defaultValue={f.name} autoComplete="off" />
            </label>
            {f.type === "choice" ? (
              <label>
                Choices, separated by commas
                <input name="options" required defaultValue={f.options.join(", ")} autoComplete="off" />
              </label>
            ) : (
              <p className="note">{CRM_FIELD_TYPES[f.type]}</p>
            )}
            <button>Save</button>
          </ActionForm>
          <ActionButton action={removeCrmField.bind(null, f.id)} className="quiet danger" confirm={`Delete “${f.name}” and what it says on every ${kind}? This can't be undone.`}>
            Delete
          </ActionButton>
        </section>
      ))}
      {fields.length < CRM_LIMITS.fields && (
        <section aria-labelledby="new-h">
          <h2 id="new-h">New field</h2>
          <ActionForm action={addCrmField.bind(null, kind)} className="fields" reset>
            <div className="fields__row">
              <label>
                Name
                <input name="name" required maxLength={60} autoComplete="off" />
              </label>
              <label>
                Kind
                <select name="type" defaultValue="text">
                  {Object.entries(CRM_FIELD_TYPES).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <label>
              For one choice, what there is to choose from
              <input name="options" placeholder="Separate several with commas" autoComplete="off" />
            </label>
            <button className="button--primary">Add field</button>
          </ActionForm>
        </section>
      )}
    </SettingsFrame>
  );
}
