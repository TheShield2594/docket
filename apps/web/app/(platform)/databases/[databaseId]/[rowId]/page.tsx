import { TRASH_DAYS } from "@platform/team/model";
import type { Metadata } from "next";
import { ActionButton } from "@/components/forms";
import Link from "@/components/link";
import { Mute } from "@/components/mute";
import { Discussion, Linked } from "@/components/record";
import { Seen } from "@/components/shell";
import { dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { markSeen } from "../../../inbox/actions";
import { commentOnRow, deleteRow } from "../../actions";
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
  const { database, row, title, history, linked, refs } = await orNotFound(team().databases.row(session, id, rowId, dayOf(new Date(), tz)));
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  return (
    <div className="page">
      <Seen action={markSeen.bind(null, [{ kind: "row", id: rowId }])} on={String(history.length)} />
      <p className="crumb">
        <Link href="/databases">Databases</Link> /{" "}
        <Link href={`/databases/${id}`} data-hotkey="u">
          {database.name}
        </Link>
      </p>
      <h1>{title}</h1>
      <div className="record">
        <div className="record__main">
          <Facts databaseId={id} rowId={rowId} name={row.name} fields={database.fields} data={row.data} refs={refs} people={members.map((m) => ({ id: m.user.id, name: m.user.name }))} canEdit={canEdit} />
          <Discussion items={history} tz={tz} me={session.user.id} canEdit={canEdit} members={members} comment={commentOnRow.bind(null, id, rowId)} attach={canEdit ? "shared" : undefined} />
        </div>
        <aside className="record__side" aria-label="Details">
          <Linked items={linked} />
          <Mute session={session} about={{ kind: "row", id: rowId }} />
          {(role === "admin" || (canEdit && row.createdBy === session.user.id)) && (
            <ActionButton action={deleteRow.bind(null, id, rowId)} className="quiet danger" confirm={`Delete this row and its discussion? You can put it back from the trash for ${TRASH_DAYS} days.`}>
              Delete row
            </ActionButton>
          )}
        </aside>
      </div>
    </div>
  );
}
