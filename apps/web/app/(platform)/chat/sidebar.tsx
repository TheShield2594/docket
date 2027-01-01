import type { Member, Session } from "@platform/auth";
import type { ChannelView } from "@platform/team/server";
import { Avatar } from "@/components/avatar";
import Link from "@/components/link";
import { ActionForm } from "@/components/forms";
import { team } from "@/lib/platform";
import { createChannel } from "./actions";
import { Drawer } from "./drawer";
import { Here } from "./here";

export async function ChatSidebar({ channels, current, members, session, canCreate }: { channels: ChannelView[]; /** A channel's ID, or a page's address. */ current?: string; members: Member[]; session: Session; canCreate: boolean }) {
  const rooms = channels.filter((c) => c.type !== "dm" && !c.archivedAt);
  const archived = channels.filter((c) => c.archivedAt);
  const dms = channels.filter((c) => c.type === "dm");
  const others = members.filter((m) => m.user.id !== session.user.id);
  // People first, with the conversation if there is one; then group conversations.
  const direct = others.map((m) => ({ id: m.user.id, name: m.user.name, user: m.user, c: dms.find((c) => c.memberIds.length === 2 && c.memberIds.includes(m.user.id)) }));
  const groups = dms.filter((c) => c.memberIds.length > 2);
  const [waiting, active] = await Promise.all([team().chat.scheduled(session), team().presence.online(session)]);
  const stuck = waiting.filter((x) => x.problem).length;
  const call = (c: ChannelView) =>
    c.calling && (
      <span className="count count--live">
        <span className="sr-only">, in a </span>call
      </span>
    );
  const isAdmin = members.some((m) => m.user.id === session.user.id && m.role === "admin");
  const row = (c: ChannelView, label: string, who?: Member["user"]) => (
    <li key={c.id}>
      <Link href={`/chat/${c.id}`} aria-current={c.id === current ? "page" : undefined} className={c.unread && c.id !== current ? "is-unread" : undefined}>
        {who && <Avatar {...who} size={20} />}
        {label}
        {who && <Here id={who.id} active={active.includes(who.id)} />}
        {c.type === "private" && <span className="count">private</span>}
        {call(c)}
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
    <Drawer unread={channels.reduce((n, c) => n + (c.id === current ? 0 : c.unread), 0)}>
      <form action="/chat/search" className="aside__find" role="search">
        <input type="search" name="q" aria-label="Search messages" placeholder="Search messages" autoComplete="off" />
      </form>
      <ul className="aside__own">
        <li>
          <Link href="/chat/saved" aria-current={current === "/chat/saved" ? "page" : undefined}>
            Saved
          </Link>
        </li>
        <li>
          <Link href="/chat/scheduled" aria-current={current === "/chat/scheduled" ? "page" : undefined}>
            Scheduled
            {waiting.length > 0 && <span className="count">{waiting.length}</span>}
            {stuck > 0 && (
              <span className="side__n">
                {stuck}
                <span className="sr-only"> not sent</span>
              </span>
            )}
          </Link>
        </li>
      </ul>
      <h2>Channels</h2>
      <ul>
        {rooms.filter((c) => c.joined).map((c) => row(c, `# ${c.name}`))}
        {rooms.filter((c) => !c.joined).map((c) => (
          <li key={c.id}>
            <Link href={`/chat/${c.id}`} aria-current={c.id === current ? "page" : undefined} className="is-quiet">
              # {c.name}
              {call(c)}
            </Link>
          </li>
        ))}
      </ul>
      {archived.length > 0 && (
        <details className="edit" open={archived.some((c) => c.id === current)}>
          <summary>Archived ({archived.length})</summary>
          <ul>{archived.map((c) => row(c, `# ${c.name}`))}</ul>
        </details>
      )}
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
            row(d.c, d.name, d.user)
          ) : (
            <li key={d.id}>
              <Link href={`/chat/with/${d.id}`} className="is-quiet">
                <Avatar {...d.user} size={20} />
                {d.name}
                <Here id={d.id} active={active.includes(d.id)} />
              </Link>
            </li>
          ),
        )}
        {groups.map((c) => row(c, c.label))}
      </ul>
      {others.length === 0 && <p className="aside__alone">There&apos;s nobody else here yet.{!isAdmin && " An admin can add people."}</p>}
      {isAdmin && (
        <Link href="/settings/people" className="aside__more">
          Add people
        </Link>
      )}
    </Drawer>
  );
}
