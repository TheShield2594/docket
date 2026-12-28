import { TRASH_DAYS } from "@platform/team/model";
import type { Metadata } from "next";
import Link from "@/components/link";
import { Favourite } from "@/components/favourite";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { Linked } from "@/components/record";
import { SeenByBadge, Sharing } from "@/components/seen-by";
import { Seen } from "@/components/shell";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { markSeen } from "../../inbox/actions";
import { deleteCanvas, renameCanvas, setPrivate } from "../actions";
import { Canvas } from "./canvas";

type Props = { params: Promise<{ canvasId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  return { title: (await orNotFound(team().canvases.get(await requireSession(), (await params).canvasId))).note.title };
}

export default async function CanvasPage({ params }: Props) {
  const session = await requireSession();
  const { canvasId: id } = await params;
  const about = { kind: "canvas", id };
  const [{ note: canvas, canChange, linked }, start, seen] = await Promise.all([orNotFound(team().canvases.get(session, id)), orNotFound(team().canvases.pull(session, id, 0)), orNotFound(team().shares.seenBy(session, about))]);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer" && canChange;
  const own = canvas.createdBy === session.user.id;
  return (
    <div className="page page--wide">
      <Seen action={markSeen.bind(null, [about])} on={id} />
      <p className="crumb">
        <Link href="/canvas" data-hotkey="u">
          Canvases
        </Link>{" "}
        <SeenByBadge seen={seen} />
      </p>
      {canEdit ? (
        <ActionForm action={renameCanvas.bind(null, id)} auto className="retitle" key={canvas.title}>
          <h1 className="sr-only">{canvas.title}</h1>
          <input name="title" defaultValue={canvas.title} required maxLength={200} aria-label="Title" autoComplete="off" />
        </ActionForm>
      ) : (
        <h1>{canvas.title}</h1>
      )}
      <Canvas key={id} id={id} title={canvas.title} start={{ seq: start.seq, update: start.update && Buffer.from(start.update).toString("base64") }} user={{ id: session.user.id, name: session.user.name }} canEdit={canEdit} />
      <aside className="under-board" aria-label="Details">
        <Sharing session={session} about={about} seen={seen} note="Cards for things they can't open don't show a title." />
        <Linked items={linked} />
        <Favourite session={session} about={about} />
        <Mute session={session} about={about} />
        <div>
          {own && canEdit && <ActionButton action={setPrivate.bind(null, id, !canvas.isPrivate)}>{canvas.isPrivate ? "Open to the whole workspace" : "Make private"}</ActionButton>}
          {canEdit && (own || role === "admin") && (
            <ActionButton action={deleteCanvas.bind(null, id)} className="quiet danger" confirm={`Delete this canvas and everything on it? You can put it back from the trash for ${TRASH_DAYS} days.`}>
              Delete canvas
            </ActionButton>
          )}
        </div>
      </aside>
    </div>
  );
}
