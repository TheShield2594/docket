import type { Metadata } from "next";
import { Documents } from "@/components/documents";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { createCanvas } from "./actions";

export const metadata: Metadata = { title: "Canvas" };

export default async function CanvasPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { q, new: adding } = await searchParams;
  const [docs, tz] = await Promise.all([orNotFound(team().canvases.list(session, q)), timeZone()]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return <Documents docs={docs} title="Canvases" one="canvas" base="/canvas" me={session.user.id} tz={tz} q={q} adding={adding} canEdit={canEdit} create={createCanvas} none="No canvases yet. A canvas is for boxes, arrows, drawings and cards, and several people can work on it at once." />;
}
