import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { CallLink } from "@/components/call-link";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { MentionInput } from "@/components/mention-input";
import { dayOf } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { addMembers, leave, post } from "../actions";
import { ReadUpTo, Stream } from "../client";
import { Guests } from "../guests";
import { Message } from "../message";
import { ChatSidebar } from "../sidebar";

type Props = { params: Promise<{ channelId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { channelId } = await params;
  const c = (await team().chat.channels(await requireSession())).find((x) => x.id === channelId);
  return { title: c ? (c.type === "dm" ? c.label : `#${c.name}`) : "Chat" };
}

const dayName = (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(d);

export default async function ChannelPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { channelId } = await params;
  const { thread: threadId, before } = await searchParams;
  const [channels, page, thread, tz, calling, guests] = await Promise.all([
    team().chat.channels(session),
    orNotFound(team().chat.messages(session, channelId, before)),
    threadId ? orNotFound(team().chat.thread(session, channelId, threadId)) : null,
    timeZone(),
    team().calls.underWay(session, channelId),
    orNotFound(team().guests.list(session, channelId)),
  ]);
  const channel = channels.find((c) => c.id === channelId);
  if (!channel) notFound();
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const approvals = await team().assistant.approvals(session, "message", [...page.messages, ...(thread ? [thread.root, ...thread.replies] : [])].flatMap((m) => [m.id, ...m.replies.map((r) => r.id)]));
  const common = { approvals, tz, canEdit: role !== "viewer", isAdmin: role === "admin", open: channel.type === "public" };
  const href = (q: Record<string, string>) => `/chat/${channelId}?${new URLSearchParams({ ...(before ? { before } : {}), ...q })}`;
  const title = channel.type === "dm" ? channel.label : `#${channel.name}`;
  const newest = page.messages.at(-1);
  // Everything on screen counts as seen, including the thread that's open.
  const seen = [...page.messages.flatMap((m) => [m.id, ...m.replies.map((r) => r.id)]), ...(thread ? thread.replies.map((r) => r.id) : [])].slice(-200);
  const missing = members.filter((m) => !channel.memberIds.includes(m.user.id));

  return (
    <div className="chat">
      <ReadUpTo channelId={channelId} newest={before ? undefined : newest?.id} seen={seen} />
      <ChatSidebar channels={channels} current={channelId} members={members} session={session} canCreate={role !== "viewer"} />
      <section className="chat__main" aria-labelledby="chat-h">
        <header className="chat__head">
          <h1 id="chat-h">{title}</h1>
          {channel.topic && <p className="note">{channel.topic}</p>}
          {team().calls.offered && <CallLink id={channelId} underWay={calling} className="push" />}
          {channel.type !== "dm" && (
            <details className={team().calls.offered ? "pop" : "pop push"}>
              <summary>
                {channel.memberIds.length} {channel.memberIds.length === 1 ? "person" : "people"}
                {guests.length > 0 && `, ${guests.length} ${guests.length === 1 ? "guest" : "guests"}`}
              </summary>
              <div className="pop__body">
                <ul>
                  {members.filter((m) => channel.memberIds.includes(m.user.id)).map((m) => (
                    <li key={m.user.id}>{m.user.name}</li>
                  ))}
                </ul>
                {missing.length > 0 && (
                  <ActionForm action={addMembers.bind(null, channelId)} reset className="fields">
                    <fieldset>
                      <legend>Add people</legend>
                      {missing.map((m) => (
                        <label key={m.user.id} className="check">
                          <input type="checkbox" name="member" value={m.user.id} /> {m.user.name}
                        </label>
                      ))}
                    </fieldset>
                    <button>Add</button>
                  </ActionForm>
                )}
                {channel.joined && (
                  <ActionButton action={leave.bind(null, channelId)} className="quiet" {...(channel.type === "private" ? { confirm: "Leave this private channel? You won't see it until someone adds you again." } : {})}>
                    Leave channel
                  </ActionButton>
                )}
                <Guests channelId={channelId} title={title} guests={guests} canEdit={role !== "viewer"} tz={tz} />
              </div>
            </details>
          )}
          <Mute session={session} about={{ kind: "channel", id: channelId }} />
        </header>
        {guests.length > 0 && <p className="chat__guests">Guests from outside can read this channel: {guests.map((g) => g.name).join(", ")}.</p>}
        <Stream newest={before ? undefined : newest?.id} key={`${channelId}:${before ?? ""}`}>
          {page.more && (
            <p className="stream__more">
              <Link href={`/chat/${channelId}?before=${page.messages[0]?.id ?? ""}`}>Older messages</Link>
            </p>
          )}
          {page.messages.length === 0 && <p className="note">This is the start of {title}. Say something below.</p>}
          {page.messages.map((m, i) => {
            const prev = page.messages[i - 1];
            const newDay = !prev || dayOf(prev.createdAt, tz) !== dayOf(m.createdAt, tz);
            return (
              <article key={m.id} aria-label={`${m.authorName}`}>
                {newDay && <h2 className="day">{dayName(m.createdAt, tz)}</h2>}
                <Message m={m} {...common} threadHref={href({ thread: m.id })} />
                {m.replyCount > 0 && (
                  <div className="replies">
                    {m.replies.map((r) => (
                      <Message key={r.id} m={r} {...common} />
                    ))}
                    {m.replyCount > m.replies.length && (
                      <Link href={href({ thread: m.id })} scroll={false}>
                        {m.replyCount - m.replies.length} more {m.replyCount - m.replies.length === 1 ? "reply" : "replies"}
                      </Link>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </Stream>
        {before ? (
          <p className="stream__more">
            <Link href={`/chat/${channelId}`}>Back to the newest messages</Link>
          </p>
        ) : (
          <ActionForm action={post.bind(null, channelId, undefined)} reset className="send">
            <MentionInput name="body" label={`Message ${title}`} placeholder={`Message ${title}`} rows={2} required enterSends attach={role === "viewer" ? undefined : channelId} autoFocus={!thread} key={channelId} />
            <button>Send</button>
          </ActionForm>
        )}
      </section>
      {thread && (
        <section className="chat__thread" aria-labelledby="thread-h">
          <header className="chat__head">
            <h2 id="thread-h">Thread</h2>
            {/* Direct messages are heard about as a whole. */}
            {channel.type !== "dm" && <Mute session={session} about={{ kind: "message", id: thread.root.id }} />}
            <Link href={before ? `/chat/${channelId}?before=${before}` : `/chat/${channelId}`} className="push" scroll={false} data-hotkey="u">
              Close
            </Link>
          </header>
          <Stream newest={thread.replies.at(-1)?.id ?? thread.root.id} key={thread.root.id}>
            <Message m={thread.root} {...common} />
            <div className="replies replies--open">
              {thread.replies.map((r) => (
                <Message key={r.id} m={r} {...common} />
              ))}
            </div>
          </Stream>
          <ActionForm action={post.bind(null, channelId, thread.root.id)} reset className="send">
            <MentionInput name="body" label="Reply" placeholder="Reply" rows={2} required enterSends attach={role === "viewer" ? undefined : channelId} autoFocus key={thread.root.id} />
            <button>Reply</button>
          </ActionForm>
        </section>
      )}
    </div>
  );
}
