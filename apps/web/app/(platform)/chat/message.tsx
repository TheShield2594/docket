import { hourClock } from "@/lib/time";
import { findMentions, mentionToken, shorten, unembed, unmention } from "@platform/team/text";
import type { LinkPreview, MessageView } from "@platform/team/server";
import { Avatar } from "@/components/avatar";
import Link from "@/components/link";
import { Approved, type Approval } from "@/components/approved";
import { ActionButton, ActionForm } from "@/components/forms";
import { TaskMark } from "@/components/record";
import { Rich } from "@/components/rich";
import { brief, fullDate } from "@/lib/dates";
import { makeTaskFrom } from "../tasks/actions";
import { dropReminder, pinMessage, react, remindOfMessage, removeMessage, saveMessage, setPreviews } from "./actions";
import { CopyLink, MarkUnread } from "./client";
import { Forward } from "./forward/dialog";
import { When } from "./later";
import { React } from "./react";
import { Edit, Quote } from "./write";

/** Pictures among the files that messages link to, by file ID. */
export type Pictures = ReadonlyMap<string, { id: string; name: string; version: number }>;

/** What someone said, to answer it. They hear of that, as when they're mentioned. */
function quoted(m: MessageView): string {
  const said = unmention(unembed(m.body)).split(/\r?\n/).filter((l) => !l.startsWith(">")).join("\n").trim();
  return `${m.mine || m.guestName ? m.authorName : mentionToken({ label: m.authorName, kind: "user", id: m.authorId })} said:\n${shorten(said || "(a quote)", 600)}`;
}

export async function Message({ m, approvals, pictures, links, tz, canEdit, isAdmin, open, at, threadHref, counts = false, writable, quotable }: { m: MessageView; approvals: ReadonlyMap<string, Approval[]>; pictures: Pictures; /** What the links in each message lead to. */ links: ReadonlyMap<string, LinkPreview[]>; tz: string; canEdit: boolean; isAdmin: boolean; /** In a channel everyone can read. */ open: boolean; /** The message a link goes to. */ at?: string | undefined; threadHref?: string; /** Not in an archived channel. */ writable: boolean; /** Whether there's a box beside it to quote it in. */ quotable: boolean; /** Whether it can be unread for this person: not in a channel they're not in, or a thread they don't follow. */ counts?: boolean }) {
  const clock = await hourClock();
  if (m.deletedAt)
    return (
      <div className="msg">
        <p className="note">This message was deleted.</p>
      </div>
    );
  const shown = findMentions(m.body).flatMap((x) => (x.kind === "file" ? (pictures.get(x.id) ?? []) : []));
  const marks = [m.editedAt && "edited", m.pinnedBy && `pinned by ${m.pinnedBy}`, m.saved && "saved", m.remindAt && `reminder ${brief(m.remindAt, tz, clock)}`].filter(Boolean);
  return (
    <div className={m.id === at ? "msg is-here" : "msg"} id={m.id} data-message={m.id}>
      <p className="msg__by">
        <Avatar name={m.authorName} picture={m.authorPicture} size={20} />
        <strong>{m.authorName}</strong>{" "}
        <time dateTime={m.createdAt.toISOString()} title={fullDate(m.createdAt, tz, clock)}>
          {brief(m.createdAt, tz, clock)}
        </time>
        {marks.length > 0 && <span className="note"> {marks.join(", ")}</span>}
      </p>
      <Rich text={m.body} base={3} plainLinks={!!m.guestName} />
      {shown.length > 0 && (
        <div className="msg__pics">
          {shown.map((p) => (
            <Link key={p.id} href={`/files/${p.id}`}>
              {/* The browser shows the file itself: nothing is resized or cached on the way. */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/files/${p.id}?version=${p.version}&view`} alt={p.name} loading="lazy" decoding="async" />
            </Link>
          ))}
        </div>
      )}
      {(links.get(m.id) ?? []).map((l) => (
        <div key={l.url} className="link-card">
          <span className="note">{l.site}</span>
          <a href={l.url} target="_blank" rel="noopener noreferrer nofollow">
            {l.title}
          </a>
          {l.description && <p>{l.description}</p>}
        </div>
      ))}
      <Approved list={approvals.get(m.id)} tz={tz} />
      {m.reactions.length > 0 && (
        <div className="reacts">
          {m.reactions.map((r) =>
            writable ? (
              <ActionButton key={r.emoji} action={react.bind(null, m.id, r.emoji)} aria-pressed={r.mine} title={r.names.join(", ")} aria-label={`${r.emoji} ${r.count}, from ${r.names.join(", ")}`} className="react">
                {r.emoji} {r.count}
              </ActionButton>
            ) : (
              <span key={r.emoji} className="note" title={r.names.join(", ")}>
                {r.emoji} {r.count}
                <span className="sr-only">, from {r.names.join(", ")}</span>
              </span>
            ),
          )}
          {writable && <React id={m.id} className="react react--add" />}
        </div>
      )}
      {m.tasks.length > 0 && (
        <ul className="msg__tasks" aria-label="Tasks from this message">
          {m.tasks.map((t) => (
            <li key={t.id}>
              <Link href={t.href}>
                <TaskMark status={t.status!} /> <span className={t.done ? "is-done" : undefined}>{t.title}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      <div className="msg__tools">
        <div className="msg__quick">
          {writable && <React id={m.id} quick className="tool" />}
        </div>
        {threadHref && (writable || m.replyCount > 0) && (
          <Link href={threadHref} scroll={false}>
            Reply
          </Link>
        )}
        <details name="message-menu">
          <summary>More</summary>
          <div className="msg__more">
            <CopyLink path={`/chat/${m.channelId}?at=${m.id}`} />
            <ActionButton action={saveMessage.bind(null, m.id, !m.saved)} className="linky">
              {m.saved ? "Remove from saved" : "Save for later"}
            </ActionButton>
            <ActionButton action={pinMessage.bind(null, m.id, !m.pinnedBy)} className="linky">
              {m.pinnedBy ? "Unpin" : "Pin for everyone here"}
            </ActionButton>
            {counts && !m.mine && <MarkUnread id={m.id} />}
            {quotable && <Quote text={quoted(m)} />}
            <Forward id={m.id} />
            {(m.mine || isAdmin) && (!m.previews || !!links.get(m.id)?.length) && (
              <ActionButton action={setPreviews.bind(null, m.id, !m.previews)} className="linky">
                {m.previews ? "Hide link previews" : "Show link previews"}
              </ActionButton>
            )}
            {m.remindAt ? (
              <ActionButton action={dropReminder.bind(null, m.id)} className="linky">
                Remove reminder
              </ActionButton>
            ) : (
              <ActionForm action={remindOfMessage.bind(null, m.id)} className="when">
                <When label="Remind me" button="Set" />
              </ActionForm>
            )}
          </div>
        </details>
        {canEdit && (
          <ActionButton action={makeTaskFrom.bind(null, `message:${m.id}`)} className="linky" title={open ? undefined : "Only you will see it, until you open it to everyone"}>
            Make a task
          </ActionButton>
        )}
        {m.mine && writable && (
          <Edit id={m.id} body={m.body} />
        )}
        {(m.mine || isAdmin) && (
          <ActionButton action={removeMessage.bind(null, m.id)} className="linky" confirm="Delete this message for everyone?">
            Delete
          </ActionButton>
        )}
      </div>
    </div>
  );
}
