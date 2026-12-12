import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { listForms } from "@/lib/forms";
import { auth, currentSession } from "@/lib/platform";

export const metadata: Metadata = { title: "Forms" };
export const dynamic = "force-dynamic";

const dateFormat = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });

export default async function FormsPage() {
  const session = await currentSession();
  if (!session) redirect("/dev/sign-in");
  auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const forms = await listForms(session.workspaceId);

  return (
    <>
      <h1>Forms</h1>
      {forms.length === 0 ? (
        <p className="empty">No forms in this workspace yet. The form builder arrives in a later step.</p>
      ) : (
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
                <td>{f.title}</td>
                <td className="tag">/f/{f.slug}</td>
                <td>{f.closed ? "Closed" : f.publishedVersion ? `Published (v${f.publishedVersion})` : "Draft"}</td>
                <td className="num">{f.responses}</td>
                <td>{dateFormat.format(f.updatedAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
