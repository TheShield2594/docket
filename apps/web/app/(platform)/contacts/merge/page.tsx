import { crmValueText } from "@platform/team/crm";
import { CONTACT_STAGE_LABEL } from "@platform/team/model";
import { emailsOf, phonesOf } from "@platform/team/server";
import { plainText } from "@platform/team/text";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { mergeContacts } from "../actions";

export const metadata: Metadata = { title: "Merge contacts" };

export default async function MergePage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { keep: keepId, other: otherId } = await searchParams;
  if (!keepId || !otherId) notFound();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "viewer") redirect(`/contacts/${keepId}`);
  const [{ keep, other, result, why }, fields] = await Promise.all([orNotFound(team().contacts.compare(session, keepId, otherId)), team().crm.fields(session, "contact")]);
  type One = typeof result;
  const rows: [string, (c: One) => string][] = [
    ["Name", (c) => c.name],
    ["Email", (c) => emailsOf(c).join("\n")],
    ["Phone", (c) => phonesOf(c).join("\n")],
    ["Company", (c) => c.company],
    ["Role", (c) => c.role],
    ["Stage", (c) => CONTACT_STAGE_LABEL[c.stage]],
    ["Website", (c) => c.website],
    ["Links", (c) => c.social.join("\n")],
    ["Tags", (c) => c.tags.join(", ")],
    ...fields.map((f): [string, (c: One) => string] => [f.name, (c) => crmValueText(c.custom[f.id])]),
    ["About", (c) => plainText(c.about, 600)],
  ];
  return (
    <div className="page">
      <p className="crumb">
        <Link href="/contacts" data-hotkey="u">
          Contacts
        </Link>
      </p>
      <header className="bar">
        <h1>Merge into {keep.name}</h1>
        <Link className="button push" href={`/contacts/merge?keep=${other.id}&other=${keep.id}`}>
          Keep the other one instead
        </Link>
      </header>
      <p>{why.length ? `Alike in: ${why.join(", ").toLowerCase()}.` : "These two don't look alike. Check that they're the same person."}</p>
      <div className="scroll-x">
        <table className="compare">
          <thead>
            <tr>
              <td />
              <th scope="col">
                <Link href={`/contacts/${keep.id}`}>{keep.name}</Link>
              </th>
              <th scope="col">
                <Link href={`/contacts/${other.id}`}>{other.name}</Link>
              </th>
              <th scope="col">Merged</th>
            </tr>
          </thead>
          <tbody>
            {rows
              .filter(([, of]) => of(keep) || of(other) || of(result))
              .map(([label, of]) => (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td>{of(keep)}</td>
                  <td>{of(other)}</td>
                  <td>
                    <strong>{of(result)}</strong>
                  </td>
                </tr>
              ))}
          </tbody>
        </table>
      </div>
      <p className="note">Comments, history, files, tasks and everything else linked to either come together on the merged contact, and links to the other one lead to it.</p>
      <ActionButton action={mergeContacts.bind(null, keep.id, other.id)} className="button--primary" confirm={`Merge ${other.name} into ${keep.name}? This can't be undone.`}>
        Merge
      </ActionButton>
    </div>
  );
}
