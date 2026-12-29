import type { Metadata } from "next";
import { Avatar } from "@/components/avatar";
import { ActionButton, ActionForm } from "@/components/forms";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { accounts, auth } from "@/lib/platform";
import { editPerson, removeCodes, removePerson } from "../actions";
import { AddPerson, ResetPassword, RoleOptions } from "./people";

export const metadata: Metadata = { title: "People" };

export default async function PeoplePage() {
  const session = await requireSession();
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const isAdmin = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "admin";
  const a = accounts();
  const manage = isAdmin && a !== null;
  const codes = new Set(manage ? a.accounts(session).flatMap((p) => (p.codes ? [p.user.id] : [])) : []);
  return (
    <SettingsFrame current="/settings/people" className="settings">
      <h1>People</h1>
      {!a && <p className="flash">This is the development sign-in, with people who are always the same. Set PLATFORM_PEOPLE_FILE to add your own.</p>}
      <section className="block" aria-labelledby="people-h">
        <h2 id="people-h">Who can sign in</h2>
        {!isAdmin && <p className="note">Admins can add and remove people.</p>}
        <ul className="rows">
          {members.map(({ user, role }) => {
            const you = user.id === session.user.id;
            return (
              <li key={user.id} className="member">
                <div className="member__top">
                  <Avatar {...user} size={36} />
                  <div>
                    <p>
                      {user.name}
                      {you && <span className="note"> (you)</span>}
                    </p>
                    <p className="note">{user.email}</p>
                  </div>
                  {codes.has(user.id) && <span className="kind">two-step</span>}
                  <span className="kind">{role}</span>
                </div>
                {manage && (
                  <details>
                    <summary aria-label={`Change ${user.name}`}>Change</summary>
                    <ActionForm action={editPerson.bind(null, user.id)} className="fields" key={`${user.name} ${user.email} ${role}`}>
                      <label>
                        Name
                        <input name="name" required maxLength={100} defaultValue={user.name} autoComplete="off" />
                      </label>
                      <label>
                        Email
                        <input name="email" type="email" required maxLength={254} defaultValue={user.email} autoComplete="off" />
                      </label>
                      <label>
                        Role
                        <select name="role" defaultValue={role}>
                          <RoleOptions />
                        </select>
                      </label>
                      <button>Save</button>
                    </ActionForm>
                    {!you && (
                      <div className="member__acts">
                        <ResetPassword id={user.id} name={user.name} />
                        {codes.has(user.id) && (
                          <ActionButton action={removeCodes.bind(null, user.id)} confirm={`Turn off two-step sign-in for ${user.name}? Do this if they've lost their phone and recovery codes.`}>
                            Turn off two-step sign-in
                          </ActionButton>
                        )}
                        <ActionButton action={removePerson.bind(null, user.id)} className="danger" confirm={`Remove ${user.name}? They're signed out and can't sign in again. What they made stays.`}>
                          Remove
                        </ActionButton>
                      </div>
                    )}
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      </section>
      {manage && (
        <section className="block" aria-labelledby="add-h">
          <h2 id="add-h">Add someone</h2>
          <p className="note">Viewers can look and chat. Editors can also make and change things. Admins can also manage people and the workspace&apos;s settings.</p>
          <AddPerson />
        </section>
      )}
    </SettingsFrame>
  );
}
