import { TRASH_DAYS } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { Mute } from "@/components/mute";
import { Discussion, Linked } from "@/components/record";
import { SeenByBadge } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../../inbox/actions";
import { NoteEditor } from "../../../notes/[noteId]/editor";
import { commentOnRow, deleteRow, duplicateRow, saveTemplate } from "../../actions";
import { FilesGo } from "../../cell";
import { Facts } from "./facts";

type Props = { params: Promise<{ databaseId: string; rowId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { databaseId, rowId } = await params;
  return { title: (await orNotFound(team().databases.row(await requireSession(), databaseId, rowId))).title };
}

export default async function RowPage({ params }: Props) {
  const session = await requireSession();
  const { databaseId: id, rowId } = await params;
  const tz = await timeZone();
  const [{ database, canChange, row, title, text, history, linked, refs }, start, seen] = await Promise.all([
    orNotFound(team().databases.row(session, id, rowId, { today: dayOf(new Date(), tz), tz })),
    orNotFound(team().databases.body.pull(session, rowId, 0)),
    orNotFound(team().shares.seenBy(session, { kind: "database", id })),
  ]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer" && canChange;
  const files = database.isPrivate ? "private" : "shared";
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "row", id: rowId }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/databases">Databases</Link> /{" "}
        <Link href={`/databases/${id}`} data-hotkey="u">
          {database.name}
        </Link>{" "}
        {!seen.everyone && <SeenByBadge seen={seen} />}
      </p>
      <h1>{title}</h1>
      <div className="record">
        <div className="record__main">
          <FilesGo value={files}>
            <Facts databaseId={id} rowId={rowId} name={row.name} fields={database.fields} data={row.data} refs={refs} people={members.map((m) => ({ id: m.user.id, name: m.user.name }))} canEdit={canEdit} />
          </FilesGo>
          {/* Whoever can only read sees nothing where nothing is written. */}
          {(canEdit || text.trim()) && <NoteEditor kind="row" key={rowId} id={rowId} start={{ seq: start.seq, update: start.update && Buffer.from(start.update).toString("base64") }} user={{ id: session.user.id, name: session.user.name }} canEdit={canEdit} isPrivate={database.isPrivate} initialText={text} />}
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={role !== "viewer"} members={members} comment={commentOnRow.bind(null, id, rowId)} attach={canEdit ? files : undefined} />
        </div>
        <aside className="record__side" aria-label="Details">
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "row", id: rowId }} />
          {canEdit && (
            <>
              <ActionButton action={duplicateRow.bind(null, id, rowId)}>Duplicate row</ActionButton>
              <details className="edit">
                <summary>Use as a template</summary>
                <ActionForm action={saveTemplate.bind(null, id, rowId)} className="fields" reset key={JSON.stringify(database.templates.map((t) => t.id))}>
                  <p className="note">New rows can then start with this one&apos;s name and values. Its links to other rows and what&apos;s written below them aren&apos;t included.</p>
                  {database.templates.length > 0 && (
                    <label>
                      Save it
                      <select name="template" defaultValue="">
                        <option value="">As a new template</option>
                        {database.templates.map((t) => (
                          <option key={t.id} value={t.id}>
                            In place of “{t.name}”
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label>
                    Name of the template
                    <input name="name" required={database.templates.length === 0} maxLength={80} autoComplete="off" placeholder={database.templates.length ? "Leave empty to keep the old one's" : undefined} />
                  </label>
                  <button>Save template</button>
                </ActionForm>
              </details>
            </>
          )}
          {canEdit && (role === "admin" || row.createdBy === session.user.id) && (
            <ActionButton action={deleteRow.bind(null, id, rowId)} className="quiet danger" confirm={`Delete this row and its discussion? You can put it back from the trash for ${TRASH_DAYS} days.`}>
              Delete row
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
