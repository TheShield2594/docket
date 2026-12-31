import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { MentionInput } from "@/components/mention-input";
import { findMentions } from "@platform/team/text";
import { Rich } from "@/components/rich";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { forwardMessage } from "../actions";
import { ChatFrame } from "../frame";

export const metadata: Metadata = { title: "Forward a message" };

export default async function Forward({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  const { m: id } = await searchParams;
  const [m, channels] = await Promise.all([typeof id === "string" ? orNotFound(team().chat.forwardable(session, id)) : null, team().chat.channels(session)]);
  if (!m) notFound();
  const files = m.isPrivate && findMentions(m.body).some((x) => x.kind === "file");
  const canAdd = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const groups = channels.filter((c) => c.type === "dm" && c.memberIds.length > 2);
  return (
    <ChatFrame session={session} current="/chat/forward" title="Forward a message">
      <blockquote className="forward">
        <p className="note">
          {m.authorName} in <Link href={m.href}>{m.where}</Link>
        </p>
        <Rich text={m.body} base={3} plainLinks={!!m.guestName} />
      </blockquote>
      <ActionForm action={forwardMessage.bind(null, m.id)} className="fields">
        <label>
          Send to
          <select name="to" required defaultValue="">
            <option value="" disabled>
              Choose a conversation
            </option>
            <optgroup label="Channels">
              {channels
                .filter((c) => c.type !== "dm")
                .map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
            </optgroup>
            <optgroup label="Direct messages">
              {auth()
                .listWorkspaceMembers(session.workspaceId)
                .filter((x) => x.user.id !== session.user.id)
                .map((x) => (
                  <option key={x.user.id} value={`with:${x.user.id}`}>
                    {x.user.name}
                  </option>
                ))}
              {groups.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.label}
                </option>
              ))}
            </optgroup>
          </select>
        </label>
        <MentionInput name="note" label="Add something (optional)" showLabel rows={2} />
        {m.isPrivate && (
          <label className="check">
            <input type="checkbox" name="confirmed" /> This was said in private. Show it{files && canAdd && ", and copies of its files,"} to the people there
          </label>
        )}
        {files && !canAdd && <p className="note">Files in it stay in the private conversation: people who aren&apos;t in it will see their names, but can&apos;t open them.</p>}
        <button className="button--primary">Forward</button>
      </ActionForm>
    </ChatFrame>
  );
}
