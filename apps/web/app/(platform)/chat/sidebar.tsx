import type { Member, Session } from "@platform/auth";
import type { ChannelView } from "@platform/team/server";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { createChannel } from "./actions";

export function ChatSidebar({ channels, current, members, session, canCreate }: { channels: ChannelView[]; current?: string; members: Member[]; session: Session; canCreate: boolean }) {
  const rooms = channels.filter((c) => c.type !== "dm");
  const dms = channels.filter((c) => c.type === "dm");
  const others = members.filter((m) => m.user.id !== session.user.id);
  // People first, with the conversation if there is one; then group conversations.
  const direct = others.map((m) => ({ id: m.user.id, name: m.user.name, c: dms.find((c) => c.memberIds.length === 2 && c.memberIds.includes(m.user.id)) }));
  const groups = dms.filter((c) => c.memberIds.length > 2);
  const row = (c: ChannelView, label: string) => (
    <li key={c.id}>
      <Link href={`/chat/${c.id}`} aria-current={c.id === current ? "page" : undefined} className={c.unread && c.id !== current ? "is-unread" : undefined}>
        {label}
        {c.type === "private" && <span className="count">private</span>}
        {c.unread > 0 && c.id !== current && (
          <span className="side__n">
            {c.unread}
            <span className="sr-only"> unread</span>
          </span>
        )}
      </Link>
    </li>
  );
  return (
    <aside className="aside" aria-label="Conversations">
      <h2>Channels</h2>
      <ul>
        {rooms.filter((c) => c.joined).map((c) => row(c, `# ${c.name}`))}
        {rooms.filter((c) => !c.joined).map((c) => (
          <li key={c.id}>
            <Link href={`/chat/${c.id}`} aria-current={c.id === current ? "page" : undefined} className="is-quiet">
              # {c.name}
            </Link>
          </li>
        ))}
      </ul>
      {canCreate && (
        <details className="edit">
          <summary>New channel</summary>
          <ActionForm action={createChannel} className="fields">
            <label>
              Name
              <input name="name" required maxLength={60} autoComplete="off" placeholder="front-desk" />
            </label>
            <label>
              What it&apos;s for
              <input name="topic" maxLength={200} autoComplete="off" />
            </label>
            <label className="check">
              <input type="checkbox" name="private" /> Private: only people added can see it
            </label>
            <fieldset>
              <legend>Add people</legend>
              {others.map((m) => (
                <label key={m.user.id} className="check">
                  <input type="checkbox" name="member" value={m.user.id} /> {m.user.name}
                </label>
              ))}
            </fieldset>
            <button>Create</button>
          </ActionForm>
        </details>
      )}
      <h2>Direct messages</h2>
      <ul>
        {direct.map((d) =>
          d.c ? (
            row(d.c, d.name)
          ) : (
            <li key={d.id}>
              <Link href={`/chat/with/${d.id}`} className="is-quiet">
                {d.name}
              </Link>
            </li>
          ),
        )}
        {groups.map((c) => row(c, c.label))}
      </ul>
    </aside>
  );
}
