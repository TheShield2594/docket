import type { Metadata } from "next";
import Link from "next/link";
import { Flash } from "@/app/(platform)/flash";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, docketMail, formsService } from "@/lib/platform";
import { createForm, importForm, setLimitMail } from "./actions";

export const metadata: Metadata = { title: "Forms" };
export const dynamic = "force-dynamic";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default async function FormsPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const forms = await orNotFound(formsService().list(session));
  const { notice, error } = await searchParams;
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const [admin, canEdit] = [role === "admin", role !== "viewer"];
  const limitMail = admin ? await docketMail()?.limitMail(session) : undefined;

  return (
    <>
      <h1>Forms</h1>
      <Flash notice={notice} error={error} />
      {canEdit && (
        <div className="tools">
          <form action={createForm} className="inline">
            <label htmlFor="title">New form</label>
            <input id="title" name="title" required maxLength={200} placeholder="Form title" autoComplete="off" />
            <button type="submit">Create</button>
          </form>
          <form action={importForm} className="inline">
            <label htmlFor="file">Import JSON</label>
            <input id="file" name="file" type="file" accept="application/json,.json" required />
            <button type="submit">Import</button>
          </form>
        </div>
      )}
      <p className="note">
        <Link href="/docket/blocks">Blocks</Link>: sections kept to use in any form.
      </p>
      {forms.length === 0 ? (
        <p className="empty">No forms in this workspace yet.{canEdit && " Create one, or import a form exported from Docket."}</p>
      ) : (
        <div className="scroll" role="region" aria-label="Forms" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th scope="col">Form</th>
              <th scope="col">Link</th>
              <th scope="col">State</th>
              <th scope="col" className="num">
                Responses
              </th>
              <th scope="col">Changed</th>
            </tr>
          </thead>
          <tbody>
            {forms.map((f) => (
              <tr key={f.id}>
                <td>
                  <Link href={`/docket/forms/${f.id}`}>{f.title}</Link>
                </td>
                <td className="tag">/f/{f.slug}</td>
                <td>
                  {f.closed ? "Closed" : f.publishedVersion ? `Live · v${f.publishedVersion}` : "Draft, not published"}
                  {f.publishedVersion && f.unpublishedChanges ? <span className="tag"> · unpublished changes</span> : null}
                </td>
                <td className="num">{f.responses}</td>
                <td>{dateFormat.format(f.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {limitMail !== undefined && (
        <form action={setLimitMail.bind(null, !limitMail)} className="inline">
          <span className="note">{limitMail ? "You're emailed, once a day at most, if the workspace goes over its plan's limit." : "You aren't emailed if the workspace goes over its plan's limit."}</span>
          <button type="submit">{limitMail ? "Stop these emails" : "Email me"}</button>
        </form>
      )}
    </>
  );
}
