import type { Session } from "@platform/auth";
import { findMentions } from "@platform/team/text";
import Link from "@/components/link";
import { MentionInput } from "@/components/mention-input";
import { Rich } from "@/components/rich";
import { orNotFound } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { SendOn } from "./dialog";

/** A message, and where to send it on to. Null once the message is gone. */
export async function ForwardForm({ session, id }: { session: Session; id: string }) {
  const [m, all] = await Promise.all([orNotFound(team().chat.forwardable(session, id)), team().chat.channels(session)]);
  if (!m) return null;
  const channels = all.filter((c) => !c.archivedAt);
  const files = m.isPrivate && findMentions(m.body).some((x) => x.kind === "file");
  const canAdd = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer";
  const groups = channels.filter((c) => c.type === "dm" && c.memberIds.length > 2);
  return (
    <>
      <blockquote className="forward">
        <p className="note">
          {m.authorName} in <Link href={m.href}>{m.where}</Link>
        </p>
        <Rich text={m.body} base={3} plainLinks={!!m.guestName} />
      </blockquote>
      <SendOn id={m.id}>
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
      </SendOn>
    </>
  );
}
