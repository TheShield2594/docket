import { REACTIONS } from "@platform/team/model";
import type { MessageView } from "@platform/team/server";
import { plainText } from "@platform/team/text";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Rich } from "@/components/rich";
import { brief, fullDate } from "@/lib/dates";
import { editMessage, react, removeMessage } from "./actions";

export function Message({ m, tz, canEdit, isAdmin, threadHref }: { m: MessageView; tz: string; canEdit: boolean; isAdmin: boolean; threadHref?: string }) {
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
      <Rich text={m.body} base={3} />
      {m.reactions.length > 0 && (
        <p className="reacts">
          {m.reactions.map((r) => (
            <ActionButton key={r.emoji} action={react.bind(null, m.id, r.emoji)} aria-pressed={r.mine} title={r.names.join(", ")} aria-label={`${r.emoji} ${r.count}, from ${r.names.join(", ")}`} className="react">
              {r.emoji} {r.count}
            </ActionButton>
          ))}
        </p>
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
        {canEdit && <Link href={`/tasks/new?from=message:${m.id}&title=${encodeURIComponent(plainText(m.body, 120))}`}>Make a task</Link>}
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
