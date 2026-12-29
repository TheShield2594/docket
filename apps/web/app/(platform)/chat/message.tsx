import { hourClock } from "@/lib/time";
import { REACTIONS } from "@platform/team/model";
import type { MessageView } from "@platform/team/server";
import { Avatar } from "@/components/avatar";
import Link from "@/components/link";
import { Approved, type Approval } from "@/components/approved";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { TaskMark } from "@/components/record";
import { Rich } from "@/components/rich";
import { brief, fullDate } from "@/lib/dates";
import { makeTaskFrom } from "../tasks/actions";
import { dropReminder, editMessage, pinMessage, react, remindOfMessage, removeMessage, saveMessage } from "./actions";
import { CopyLink } from "./client";
import { When } from "./later";

export async function Message({ m, approvals, tz, canEdit, isAdmin, open, at, threadHref }: { m: MessageView; approvals: ReadonlyMap<string, Approval[]>; tz: string; canEdit: boolean; isAdmin: boolean; /** In a channel everyone can read. */ open: boolean; /** The message a link goes to. */ at?: string | undefined; threadHref?: string }) {
  const clock = await hourClock();
  if (m.deletedAt)
    return (
      <div className="msg">
        <p className="note">This message was deleted.</p>
      </div>
    );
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
      <Approved list={approvals.get(m.id)} tz={tz} />
      {m.reactions.length > 0 && (
        <p className="reacts">
          {m.reactions.map((r) => (
            <ActionButton key={r.emoji} action={react.bind(null, m.id, r.emoji)} aria-pressed={r.mine} title={r.names.join(", ")} aria-label={`${r.emoji} ${r.count}, from ${r.names.join(", ")}`} className="react">
              {r.emoji} {r.count}
            </ActionButton>
          ))}
        </p>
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
        {threadHref && (
          <Link href={threadHref} scroll={false}>
            Reply
          </Link>
        )}
        <details name="message-menu">
          <summary>React</summary>
          <p className="reacts">
            {REACTIONS.map((e) => (
              <ActionButton key={e} action={react.bind(null, m.id, e)} aria-label={`React with ${e}`} className="react">
                {e}
              </ActionButton>
            ))}
          </p>
        </details>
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
            <Link href={`/chat/forward?m=${m.id}`}>Forward</Link>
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
        {m.mine && (
          <details name="message-menu">
            <summary>Edit</summary>
            <ActionForm action={editMessage.bind(null, m.id)} className="fields" key={m.body}>
              <MentionInput name="body" label="Message" defaultValue={m.body} rows={3} required />
              <button>Save</button>
            </ActionForm>
          </details>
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
