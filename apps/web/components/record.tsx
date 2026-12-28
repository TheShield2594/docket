import type { Member } from "@platform/auth";
import { CONTACT_STAGE_LABEL, TASK_STATUS_LABEL, PRIORITIES, kindLabel, type EntityRef, type TaskStatus } from "@platform/team/model";
import type { HistoryItem } from "@platform/team/server";
import Link from "./link";
import type { ReactNode } from "react";
import { brief, dayLabel, fullDate } from "@/lib/dates";
import { ActionForm } from "./forms";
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
                <span className={l.done ? "is-done" : undefined}>{l.title}</span>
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

function change(h: Extract<HistoryItem, { type: "change" }>, names: (id: string | null | undefined) => string): string {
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
    case "repeated":
      return to ? `repeated it, next due ${dayLabel(to)}` : "repeated it";
    case "cell":
      return to ? `set ${from} to “${to}”` : `cleared ${from}`;
    case "linked":
      return `${to} in ${from}`;
    case "projectId":
      return to ? "changed the project" : "took it out of its project";
    default:
      return "changed it";
  }
}

export function Discussion({ items, tz, members, comment, attach }: { items: HistoryItem[]; tz: string; members: Member[]; comment: (data: FormData) => Promise<{ error?: string }>; attach?: Attach | undefined }) {
  const names = (id: string | null | undefined) => members.find((m) => m.user.id === id)?.user.name ?? "a former member";
  return (
    <section className="talk" aria-labelledby="talk-h">
      <h2 id="talk-h">Discussion</h2>
      <ol>
        {items.map((h) => (
          <li key={h.row.id} className={`talk__${h.type}`}>
            {h.type === "change" ? (
              <p>
                <strong>{h.name}</strong> {change(h, names)} <time dateTime={h.at.toISOString()} title={fullDate(h.at, tz)}>{brief(h.at, tz)}</time>
              </p>
            ) : (
              <>
                <p className="talk__by">
                  <strong>{h.name}</strong> <time dateTime={h.at.toISOString()} title={fullDate(h.at, tz)}>{brief(h.at, tz)}</time>
                </p>
                <Rich text={h.row.body} />
              </>
            )}
          </li>
        ))}
      </ol>
      <ActionForm action={comment} reset className="talk__form">
        <MentionInput name="body" label="Comment" placeholder="Comment. @ links people, tasks, notes, mail…" rows={2} required attach={attach} />
        <button type="submit">Comment</button>
      </ActionForm>
    </section>
  );
}
