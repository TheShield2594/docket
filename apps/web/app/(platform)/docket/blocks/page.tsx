import type { Metadata } from "next";
import Link from "next/link";
import { Flash } from "@/app/(platform)/flash";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, blocks } from "@/lib/platform";

export const metadata: Metadata = { title: "Blocks" };
export const dynamic = "force-dynamic";

/** Sections kept to use in any form. */
export default async function BlocksPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const list = await orNotFound(blocks().list(session));
  const { notice, error } = await searchParams;
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return (
    <>
      <p className="note">
        <Link href="/docket">Forms</Link> /
      </p>
      <h1>Blocks</h1>
      <Flash notice={notice} error={error} />
      <p className="note">Sections to put in any form. A form gets its own copy, so changing a block here changes no form.</p>
      {list.length === 0 ? (
        <p className="empty">No blocks yet. {canEdit && "Open a form, choose one of its sections, then “Save this section as a block”."}</p>
      ) : (
        <div className="scroll" role="region" aria-label="Blocks" tabIndex={0}>
          <table>
            <thead>
              <tr>
                <th scope="col">Block</th>
                <th scope="col">What it&apos;s for</th>
                <th scope="col" className="num">
                  Questions
                </th>
              </tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.id}>
                  <td>{canEdit ? <Link href={`/docket/blocks/${b.id}`}>{b.name}</Link> : b.name}</td>
                  <td>{b.description}</td>
                  <td className="num">{b.section.fields.length}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
