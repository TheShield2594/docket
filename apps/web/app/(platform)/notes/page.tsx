import type { Metadata } from "next";
import { Documents } from "@/components/documents";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { createNote } from "./actions";

export const metadata: Metadata = { title: "Notes" };

export default async function NotesPage({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { q, new: adding } = await searchParams;
  const [docs, tz] = await Promise.all([orNotFound(team().notes.list(session, q)), timeZone()]);
  const canEdit = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  return <Documents docs={docs} title="Notes" one="note" base="/notes" me={session.user.id} tz={tz} q={q} adding={adding} canEdit={canEdit} create={createNote} none="No notes yet. Everyone in a note can write at the same time." />;
}
