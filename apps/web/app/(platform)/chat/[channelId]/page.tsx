import type { Metadata } from "next";
import Link from "@/components/link";
import { notFound } from "next/navigation";
import { after } from "next/server";
import { Fragment } from "react";
import { CallLink } from "@/components/call-link";
import { Huddle } from "@/components/huddle";
import { Assist } from "@/components/assist";
import { ActionButton, ActionForm } from "@/components/forms";
import { Mute } from "@/components/mute";
import { MentionInput } from "@/components/mention-input";
import { brief, dayOf } from "@/lib/dates";
import { findMentions, plainText } from "@platform/team/text";
import type { MessageView } from "@platform/team/server";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { draftKey } from "@/lib/drafts";
import { hourClock, timeZone } from "@/lib/time";
import { addMembers, archiveChannel, followThread, leave, pinMessage, post, updateChannel } from "../actions";
import { NewLine, ReadUpTo, Stream } from "../client";
import { Guests } from "../guests";
import { Here } from "../here";
import { SendLater } from "../later";
import { Message } from "../message";
import { ChatSidebar } from "../sidebar";
import { Typing } from "../typing";
import { EditLast } from "../write";

type Props = { params: Promise<{ channelId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { channelId } = await params;
  const c = (await team().chat.channels(await requireSession())).find((x) => x.id === channelId);
  return { title: c ? (c.type === "dm" ? c.label : `#${c.name}`) : "Chat" };
}

const dayName = (d: Date, tz: string) => new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", timeZone: tz }).format(d);

function Archived({ id, by, on, canManage }: { id: string; by: string | null; on: string; canManage: boolean }) {
  return (
    <div className="chat__archived">
      <p className="note">
        {by} archived this channel, {on}. It can be read, but not written in.
      </p>
      {canManage && <ActionButton action={archiveChannel.bind(null, id, false)}>Take out of the archive</ActionButton>}
    </div>
  );
}

export default async function ChannelPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { channelId } = await params;
  const { thread: asked, before, at: wanted } = await searchParams;
  const place = wanted ? await orNotFound(team().chat.place(session, channelId, wanted)) : null;
  const threadId = asked ?? (place?.isReply ? place.root : undefined);
  const at = place ? wanted : undefined;
  const [channels, newestPage, thread, tz, calling, guests, pins, waiting, active] = await Promise.all([
    team().chat.channels(session),
    orNotFound(team().chat.messages(session, channelId, before)),
    threadId ? orNotFound(team().chat.thread(session, channelId, threadId)) : null,
    timeZone(),
    team().calls.underWay(session, channelId),
    orNotFound(team().guests.list(session, channelId)),
    orNotFound(team().chat.pins(session, channelId)),
    team().chat.scheduled(session),
    team().presence.online(session),
  ]);
  const clock = await hourClock();
  // Only as far back as the link needs, so a recent message is shown with the rest of today and the box to answer in.
  const around = place && !before && !newestPage.messages.some((m) => m.id === place.root) ? place.root : undefined;
  const page = around ? await orNotFound(team().chat.messages(session, channelId, undefined, around)) : newestPage;
  const old = !!before || (!!around && page.newer);
  const channel = channels.find((c) => c.id === channelId);
  if (!channel) notFound();
  const members = auth().listWorkspaceMembers(session.workspaceId);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const onScreen = [...page.messages, ...(thread ? [thread.root, ...thread.replies] : [])].flatMap((m) => [m, ...m.replies]);
  const [approvals, previews, pictures] = await Promise.all([
    team().assistant.approvals(session, "message", onScreen.map((m) => m.id)),
    team().previews.of(session, onScreen),
    team().files.pictures(session, onScreen.flatMap((m) => findMentions(m.body).flatMap((x) => (x.kind === "file" ? x.id : [])))),
  ]);
  // Not while someone waits. The page hears once there's something to show.
  if (previews.missing.length) after(() => team().previews.fetch(session, channelId, previews.missing).catch((e: unknown) => console.error("Couldn't look up links:", e)));
  const archived = channel.archivedAt !== null;
  const common = { approvals, pictures, links: previews.shown, writable: !archived, tz, canEdit: role !== "viewer", isAdmin: role === "admin", open: channel.type === "public", at };
  const here: Record<string, string> | undefined = before ? { before } : around ? { at: around } : undefined;
  const href = (q: Record<string, string>) => `/chat/${channelId}?${new URLSearchParams({ ...here, ...q })}`;
  const later = (parentId: string | null) => waiting.filter((x) => x.channelId === channelId && (parentId ? x.parentId === parentId : !x.parentId)).length;
  const title = channel.type === "dm" ? channel.label : `#${channel.name}`;
  const newest = page.messages.at(-1);
  // Everything on screen counts as seen, including the thread that's open.
  const seen = [...page.messages.flatMap((m) => [m.id, ...m.replies.map((r) => r.id)]), ...(thread ? thread.replies.map((r) => r.id) : [])].slice(-200);
  // In a direct conversation, replies are unread like anything else.
  const inOrder = channel.type === "dm" ? page.messages.flatMap((m) => [m, ...m.replies, ...m.laterReplies]) : page.messages;
  // Someone may have reacted to what you wrote.
  const news = onScreen.flatMap((m) => (m.mine ? [`${m.id}${m.reactedAt?.getTime() ?? ""}`, ...m.reactions.map((r) => `${r.emoji}${r.count}`)] : [])).join();
  const firstNew = (list: MessageView["laterReplies"]) => list.find((m) => !m.mine && !m.deletedAt && channel.readAt && m.createdAt > channel.readAt)?.id;
  const heard = channel.type === "dm" || !!thread?.following;
  const partner = channel.type === "dm" && channel.memberIds.length === 2 ? channel.memberIds.find((id) => id !== session.user.id) : undefined;
  const missing = members.filter((m) => !channel.memberIds.includes(m.user.id));

  return (
    <div className="chat">
      <ReadUpTo channelId={channelId} newest={old ? undefined : page.latest} seen={seen} news={news} mine={page.latestMine} key={channelId} />
      <ChatSidebar channels={channels} current={channelId} members={members} session={session} canCreate={role !== "viewer"} />
      <section className="chat__main" data-drop aria-labelledby="chat-h">
        <header className="chat__head">
          <h1 id="chat-h">{title}</h1>
          {partner && <Here id={partner} active={active.includes(partner)} say />}
          {channel.topic && <p className="note">{channel.topic}</p>}
          {team().calls.offered && !archived && <CallLink id={channelId} underWay={calling} className="push" />}
          {team().calls.offered && !archived && <Huddle id={channelId} underWay={calling} />}
          {channel.type !== "dm" && (
            <details className={team().calls.offered && !archived ? "pop" : "pop push"}>
              <summary>
                {channel.memberIds.length} {channel.memberIds.length === 1 ? "person" : "people"}
                {guests.length > 0 && `, ${guests.length} ${guests.length === 1 ? "guest" : "guests"}`}
              </summary>
              <div className="pop__body">
                <ul>
                  {members.filter((m) => channel.memberIds.includes(m.user.id)).map((m) => (
                    <li key={m.user.id}>
                      {m.user.name}
                      <Here id={m.user.id} active={active.includes(m.user.id)} />
                    </li>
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
          {channel.canManage && !archived && (
            <details className="pop">
              <summary>Settings</summary>
              <div className="pop__body">
                <ActionForm action={updateChannel.bind(null, channelId)} className="fields" key={`${channel.name}:${channel.topic}`}>
                  <label>
                    Name
                    <input name="name" required maxLength={60} autoComplete="off" defaultValue={channel.name} />
                  </label>
                  <label>
                    What it&apos;s for
                    <input name="topic" maxLength={200} autoComplete="off" defaultValue={channel.topic} />
                  </label>
                  <button>Save</button>
                </ActionForm>
                <ActionButton action={archiveChannel.bind(null, channelId, true)} className="quiet" confirm={`Archive ${title}? Everything in it can still be read and found, but nobody can write in it until it's taken out again.`}>
                  Archive channel
                </ActionButton>
              </div>
            </details>
          )}
          {pins.length > 0 && (
            <details className="pop">
              <summary>
                {pins.length} pinned<span className="sr-only"> {pins.length === 1 ? "message" : "messages"}</span>
              </summary>
              <div className="pop__body pins">
                <ul>
                  {pins.map((p) => (
                    <li key={p.id}>
                      <Link href={p.href}>{plainText(p.body, 140)}</Link>
                      <span className="note">
                        {p.authorName}, {brief(p.createdAt, tz, clock)}. Pinned by {p.pinnedBy}.{" "}
                        <ActionButton action={pinMessage.bind(null, p.id, false)} className="linky" aria-label={`Unpin: ${plainText(p.body, 60)}`}>
                          Unpin
                        </ActionButton>
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            </details>
          )}
          <Assist session={session} about={{ kind: "channel", id: channelId }} />
          <Mute session={session} about={{ kind: "channel", id: channelId }} />
        </header>
        {guests.length > 0 && <p className="chat__guests">Guests from outside can read this channel: {guests.map((g) => g.name).join(", ")}.</p>}
        {wanted && !place && (
          <p className="chat__guests" role="status">
            The message this link goes to isn&apos;t here. It may have been deleted.
          </p>
        )}
        <Stream newest={old ? undefined : newest?.id} mine={newest?.mine} at={place?.root} unread={old ? undefined : firstNew(inOrder)} key={`${channelId}:${before ?? around ?? ""}`}>
          {page.more && (
            <p className="stream__more">
              <Link href={`/chat/${channelId}?before=${page.messages[0]?.id ?? ""}`}>Older messages</Link>
            </p>
          )}
          {page.messages.length === 0 && <p className="note">This is the start of {title}. {!archived && "Say something below."}</p>}
          {page.messages.map((m, i) => {
            const prev = page.messages[i - 1];
            const newDay = !prev || dayOf(prev.createdAt, tz) !== dayOf(m.createdAt, tz);
            return (
              <article key={m.id} aria-label={`${m.authorName}`}>
                {newDay && <h2 className="day">{dayName(m.createdAt, tz)}</h2>}
                <NewLine id={m.id} />
                <Message m={m} {...common} quotable={!archived && !old} counts={channel.joined} threadHref={href({ thread: m.id })} />
                {m.replyCount > 0 && (
                  <div className="replies">
                    {m.replies.map((r) => (
                      <Fragment key={r.id}>
                        <NewLine id={r.id} />
                        <Message m={r} {...common} quotable={!archived && !old} />
                      </Fragment>
                    ))}
                    <NewLine id={m.laterReplies.map((r) => r.id)} />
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
        {old ? (
          <p className="stream__more">
            <Link href={`/chat/${channelId}`}>Back to the newest messages</Link>
          </p>
        ) : archived ? (
          <Archived id={channelId} by={channel.archivedByName} on={brief(channel.archivedAt!, tz, clock)} canManage={channel.canManage} />
        ) : (
          <ActionForm action={post.bind(null, channelId, undefined)} reset className="send">
            <MentionInput name="body" label={`Message ${title}`} placeholder={`Message ${title}`} rows={2} required enterSends attach={role === "viewer" ? undefined : channelId} autoFocus={!thread} emoji everyone={channel.type === "dm" ? undefined : { people: channel.memberIds.length }} draft={draftKey(session.user.id, channelId)} key={channelId} />
            <Typing channelId={channelId} last={newest && { id: newest.id, by: newest.authorId }} key={`typing:${channelId}`} />
            <button>Send</button>
            <SendLater waiting={later(null)} />
            <EditLast />
          </ActionForm>
        )}
      </section>
      {thread && (
        <section className="chat__thread" data-drop aria-labelledby="thread-h">
          <header className="chat__head">
            <h2 id="thread-h">Thread</h2>
            {/* Direct messages are heard about as a whole. */}
            {channel.type !== "dm" && (
              <ActionButton action={followThread.bind(null, thread.root.id, !thread.following)} className="quiet" title={thread.following ? "New replies come to your inbox" : "Have new replies come to your inbox"}>
                {thread.following ? "Stop following" : "Follow"}
              </ActionButton>
            )}
            {channel.type !== "dm" && thread.following && <Mute session={session} about={{ kind: "message", id: thread.root.id }} />}
            <Assist session={session} about={{ kind: "message", id: thread.root.id }} />
            <Link href={here ? href({}) : `/chat/${channelId}`} className="push" scroll={false} data-hotkey="u">
              Close
            </Link>
          </header>
          <Stream newest={thread.replies.at(-1)?.id ?? thread.root.id} mine={thread.replies.at(-1)?.mine} at={at} unread={heard ? firstNew(thread.replies) : undefined} key={thread.root.id}>
            <Message m={thread.root} {...common} quotable={!archived} counts={channel.joined} />
            <div className="replies replies--open">
              {thread.replies.map((r) => (
                <Fragment key={r.id}>
                  <NewLine id={r.id} />
                  <Message m={r} {...common} quotable={!archived} counts={channel.joined && heard} />
                </Fragment>
              ))}
            </div>
          </Stream>
          {!archived && <ActionForm action={post.bind(null, channelId, thread.root.id)} reset className="send">
            <MentionInput name="body" label="Reply" placeholder="Reply" rows={2} required enterSends attach={role === "viewer" ? undefined : channelId} autoFocus emoji draft={draftKey(session.user.id, channelId, thread.root.id)} key={thread.root.id} />
            <Typing channelId={channelId} thread={thread.root.id} last={((r) => r && { id: r.id, by: r.authorId })(thread.replies.at(-1))} key={`typing:${thread.root.id}`} />
            <button>Reply</button>
            <SendLater waiting={later(thread.root.id)} />
            <EditLast />
          </ActionForm>}
        </section>
      )}
    </div>
  );
}
