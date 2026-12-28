import { TRASH_DAYS } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { Mute } from "@/components/mute";
import { Discussion, Linked } from "@/components/record";
import { Seen } from "@/components/shell";
import { dayOf, fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../../inbox/actions";
import { NoteEditor } from "../../../notes/[noteId]/editor";
import { commentOnRow, copyRow, deleteRow } from "../../actions";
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
  const { database, canChange, row, title, history, linked, refs } = await orNotFound(team().databases.row(session, id, rowId, dayOf(new Date(), tz)));
  const [start, versions] = await Promise.all([orNotFound(team().pages.pull(session, rowId, 0)), team().pages.versions(session, rowId, 5)]);
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer" && canChange;
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "row", id: rowId }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/databases">Databases</Link> /{" "}
        <Link href={`/databases/${id}`} data-hotkey="u">
          {database.name}
        </Link>{" "}
        {row.isTemplate && <span className="kind">template</span>}
      </p>
      <h1>{title}</h1>
      <div className="record">
        <div className="record__main">
          <Facts databaseId={id} rowId={rowId} name={row.name} fields={database.fields} data={row.data} refs={refs} people={members.map((m) => ({ id: m.user.id, name: m.user.name }))} canEdit={canEdit} />
          <NoteEditor key={rowId} databaseId={id} id={rowId} start={{ seq: start.seq, update: start.update && Buffer.from(start.update).toString("base64") }} user={{ id: session.user.id, name: session.user.name }} canEdit={canEdit} isPrivate={database.everyone === "none"} />
          <Discussion items={history} tz={tz} members={members} comment={commentOnRow.bind(null, id, rowId)} attach={canEdit ? { database: id } : undefined} />
        </div>
        <aside className="record__side" aria-label="Details">
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "row", id: rowId }} />
          {versions.length > 0 && (
            <section className="block" aria-labelledby="versions-h">
              <h2 id="versions-h">Earlier versions</h2>
              <ul className="linked">
                {versions.map((v) => (
                  <li key={v.id}>
                    <Link href={`/databases/${id}/${rowId}/history?at=${v.id}`}>
                      <span>{fullDate(v.savedAt, tz)}</span>
                      <span className="linked__detail">{v.savedByName}</span>
                    </Link>
                  </li>
                ))}
              </ul>
              <Link href={`/databases/${id}/${rowId}/history`}>Go through all versions</Link>
            </section>
          )}
          {canEdit && (
            <ActionButton action={copyRow.bind(null, id, rowId, false)} title="Its discussion isn't copied">
              Duplicate
            </ActionButton>
          )}
          {canEdit && !row.isTemplate && (
            <ActionButton action={copyRow.bind(null, id, rowId, true)} title="Makes a copy that new rows can start from">
              Make a template from this
            </ActionButton>
          )}
          {canEdit && (role === "admin" || row.createdBy === session.user.id) && (
            <ActionButton action={deleteRow.bind(null, id, rowId)} className="quiet danger" confirm={`Delete this ${row.isTemplate ? "template" : "row"} and its discussion? You can put it back from the trash for ${TRASH_DAYS} days.`}>
              Delete {row.isTemplate ? "template" : "row"}
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
