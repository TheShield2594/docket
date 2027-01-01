import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { ChatSidebar } from "./sidebar";

export const metadata: Metadata = { title: "Chat" };

export default async function ChatHome() {
  const session = await requireSession();
  const channels = await orNotFound(team().chat.channels(session));
  const open = channels.filter((c) => !c.archivedAt);
  const first = open.find((c) => c.unread) ?? open.find((c) => c.joined && c.type !== "dm") ?? open.find((c) => c.type === "public");
  if (first) redirect(`/chat/${first.id}`);
  return (
    <div className="page">
      <h1>Chat</h1>
      <div className="with-aside">
        <ChatSidebar channels={channels} members={auth().listWorkspaceMembers(session.workspaceId)} session={session} canCreate={auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer"} />
        <div className="empty">
          <p>No channels yet. Create one for a team or a topic, or write to someone directly.</p>
        </div>
      </div>
    </div>
  );
}
