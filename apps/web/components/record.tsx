import { hourClock } from "@/lib/time";
import type { Clock, Member } from "@platform/auth";
import { CONTACT_STAGE_LABEL, TASK_STATUS_LABEL, PRIORITIES, kindLabel, type EntityRef, type TaskStatus } from "@platform/team/model";
import type { HistoryItem } from "@platform/team/server";
import { plainText } from "@platform/team/text";
import { Avatar } from "./avatar";
import Link from "./link";
import type { ReactNode } from "react";
import { auth } from "@/lib/platform";
import { brief, dayLabel, fullDate, sayTime } from "@/lib/dates";
import { resolveDiscussion } from "@/app/(platform)/comment-actions";
import { About, AnchorField, Answer, Comment } from "./comment";
import { ActionButton, ActionForm } from "./forms";
import { MentionInput, type Attach } from "./mention-input";
import { Rich } from "./rich";

/** Everything pointing at this, and everything it points at. */
export function Linked({ items, children, id = "linked", title = "Linked", empty = "Nothing yet. Type @ in any text to link something here." }: { items: EntityRef[]; children?: ReactNode; id?: string; title?: string; /** Said when there's nothing. With null, it isn't shown at all then. */ empty?: string | null }) {
  if (empty === null && !items.length && !children) return null;
  return (
    <section className="block" aria-labelledby={`${id}-h`}>
      <h2 id={`${id}-h`}>{title}</h2>
      {items.length === 0 ? (
        empty && <p className="note">{empty}</p>
      ) : (
        <ul className="linked">
          {items.map((l) => (
            <li key={l.href}>
              <Link href={l.href}>
                <span className="kind">{kindLabel(l.kind)}</span>
                <span className={l.done ? "is-done" : undefined}>
                  {l.icon && `${l.icon} `}
                  {l.title}
                </span>
                {l.detail && <span className="linked__detail">{l.detail}</span>}
              </Link>
            </li>
          ))}
        </ul>
      )}
      {children}
    </section>
  );
}

export function PeopleOptions({ members, none = "Nobody" }: { members: Member[]; none?: string }) {
  return (
    <>
      <option value="">{none}</option>
      {members.map((m) => (
        <option key={m.user.id} value={m.user.id}>
          {m.user.name}
        </option>
      ))}
    </>
  );
}

export { TaskMark } from "./task-mark";

function change(h: Extract<HistoryItem, { type: "change" }>, names: (id: string | null | undefined) => string, clock: Clock): string {
  const { from, to } = h.row.detail;
  switch (h.row.type) {
    case "created":
      return "added this";
    case "status":
      return `moved it from ${TASK_STATUS_LABEL[from as TaskStatus]} to ${TASK_STATUS_LABEL[to as TaskStatus]}`;
    case "stage":
      return `moved it from ${from ?? CONTACT_STAGE_LABEL.lead} to ${to}`;
    case "assigneeId":
      return to ? `assigned it to ${names(to)}` : "unassigned it";
    case "title":
      return `renamed it from “${from}”`;
    case "body":
      return "changed the description";
    case "priority":
      return `set the priority to ${PRIORITIES[Number(to)]?.toLowerCase()}`;
    case "dueOn":
      return to ? `set it due ${dayLabel(to)}` : "removed the due date";
    case "dueTime":
      return to ? `set it due at ${sayTime(to, clock)}` : "removed the due time";
    case "sectionId":
      return to ? "moved it to another section" : "took it out of its section";
    case "label":
      return to ? `added the label ${to}` : `took off the label ${from}`;
    case "isPrivate":
      return to ? "made it private" : "opened it to everyone";
    case "repeated":
      return to ? `repeated it, next due ${dayLabel(to)}` : "repeated it";
    case "cell":
      return to ? `set ${from} to “${to}”` : `cleared ${from}`;
    case "linked":
      return `${to} in ${from}`;
    case "followUp":
      return to ? `set a follow-up for ${dayLabel(to)}` : "cleared the follow-up";
    case "merged":
      return `merged ${from} into this`;
    case "projectId":
      return to ? "changed the project" : "took it out of its project";
    default:
      return "changed it";
  }
}

type Said = Extract<HistoryItem, { type: "comment" }>;

export async function Discussion({ items, tz, members, me, canEdit, comment, attach, about }: { items: HistoryItem[]; tz: string; members: Member[]; /** Who's looking. */ me: string; canEdit: boolean; comment: (data: FormData) => Promise<{ error?: string }>; attach?: Attach | undefined; /** On a note, comments can be about a part of it. `gone` has the ones whose part has been deleted. */ about?: { gone: string[] } }) {
  const clock = await hourClock();
  const names = (id: string | null | undefined) => (id && members[0] && auth().nameOf(members[0].workspaceId, id)) || "a former member";
  const answers = new Map<string, Said[]>();
  for (const h of items) if (h.type === "comment" && h.row.parentId) answers.set(h.row.parentId, [...(answers.get(h.row.parentId) ?? []), h]);
  const when = (at: Date) => (
    <time dateTime={at.toISOString()} title={fullDate(at, tz, clock)}>
      {brief(at, tz, clock)}
    </time>
  );
  const one = (h: Said, hasAnswers = false) =>
    h.row.deletedAt ? (
      <p className="note">This comment was deleted.</p>
    ) : (
      <>
        <p className="talk__by">
          <Avatar name={h.name} picture={members.find((m) => m.user.id === h.row.authorId)?.user.picture} size={20} />
          <strong>{h.name}</strong> {when(h.at)}
          {h.row.editedAt && (
            <span className="note" title={fullDate(h.row.editedAt, tz, clock)}>
              {" "}
              edited
            </span>
          )}
        </p>
        <Comment id={h.row.id} body={h.row.body} mine={h.row.authorId === me} hasAnswers={hasAnswers}>
          <Rich text={h.row.body} />
        </Comment>
      </>
    );
  const whole = (h: Said) => {
    const under = answers.get(h.row.id) ?? [];
    const done = !!h.row.resolvedAt;
    const settle = (canEdit || h.row.authorId === me) && (
      <ActionButton action={resolveDiscussion.bind(null, h.row.id, !done)} className="linky">
        {done ? "Open again" : "Resolve"}
      </ActionButton>
    );
    const all = (
      <>
        {h.row.anchor && <About id={h.row.id} quote={h.row.anchor.quote} gone={!!about?.gone.includes(h.row.id)} />}
        {one(h, under.length > 0)}
        {under.length > 0 && (
          <ol className="talk__under">
            {under.map((r) => (
              <li key={r.row.id}>{one(r)}</li>
            ))}
          </ol>
        )}
        <div className="talk__acts">
          <Answer to={h.row.id} comment={comment} />
          {settle}
        </div>
      </>
    );
    if (!done) return all;
    return (
      <details className="talk__done">
        <summary>
          <span className="kind">resolved</span> {h.row.deletedAt ? "A deleted comment" : `${h.name}: ${plainText(h.row.body, 80)}`}
          <span className="note"> by {names(h.row.resolvedBy)}</span>
        </summary>
        {all}
      </details>
    );
  };
  return (
    <section className="talk" aria-labelledby="talk-h">
      <h2 id="talk-h">Discussion</h2>
      <ol>
        {items
          .filter((h) => h.type === "change" || !h.row.parentId)
          .map((h) => (
            <li key={h.row.id} className={`talk__${h.type}`}>
              {h.type === "change" ? (
                <p>
                  <strong>{h.name}</strong> {change(h, names, clock)} {when(h.at)}
                </p>
              ) : (
                whole(h)
              )}
            </li>
          ))}
      </ol>
      <ActionForm action={comment} reset className="talk__form">
        {about && <AnchorField />}
        <MentionInput name="body" label="Comment" placeholder="Comment. @ links people, tasks, notes, mail…" rows={2} required attach={attach} />
        <button type="submit">Comment</button>
      </ActionForm>
    </section>
  );
}
