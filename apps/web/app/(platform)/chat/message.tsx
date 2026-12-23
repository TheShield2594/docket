import { REACTIONS } from "@platform/team/model";
import type { MessageView } from "@platform/team/server";
import Link from "@/components/link";
import { Approved, type Approval } from "@/components/approved";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { TaskMark } from "@/components/record";
import { Rich } from "@/components/rich";
import { brief, fullDate } from "@/lib/dates";
import { makeTaskFrom } from "../tasks/actions";
import { editMessage, react, removeMessage } from "./actions";

export function Message({ m, approvals, tz, canEdit, isAdmin, open, threadHref }: { m: MessageView; approvals: ReadonlyMap<string, Approval[]>; tz: string; canEdit: boolean; isAdmin: boolean; /** In a channel everyone can read. */ open: boolean; threadHref?: string }) {
  if (m.deletedAt)
    return (
      <div className="msg">
        <p className="note">This message was deleted.</p>
      </div>
    );
  return (
    <div className="msg" id={m.id}>
      <p className="msg__by">
        <strong>{m.authorName}</strong>{" "}
        <time dateTime={m.createdAt.toISOString()} title={fullDate(m.createdAt, tz)}>
          {brief(m.createdAt, tz)}
        </time>
        {m.editedAt && <span className="note"> edited</span>}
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
        {canEdit && (
          <ActionButton action={makeTaskFrom.bind(null, `message:${m.id}`, !open)} className="linky" {...(open ? {} : { confirm: "Make a task from this message? Everyone in the workspace will see the task, with this message's text in it." })}>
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
