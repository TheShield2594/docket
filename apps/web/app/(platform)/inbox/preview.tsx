import { hourClock } from "@/lib/time";
import type { Session } from "@platform/auth";
import { PRIORITIES, TASK_STATUS_LABEL } from "@platform/team/model";
import { TeamError, type InboxItem, type MessageView } from "@platform/team/server";
import type { ReactNode } from "react";
import { Rich } from "@/components/rich";
import { TaskMark } from "@/components/task-mark";
import { brief, dayLabel, dayOf, fullDate, sayTime, timeOnly } from "@/lib/dates";
import { team } from "@/lib/platform";
import { splitQuote } from "@/lib/quote";

const MOST_MAILS = 3;
const MOST_MESSAGES = 8;
/** Enough of a long text to know what it's about. */
const LONG = 4000;
const start = (text: string) => (text.length > LONG ? `${text.slice(0, LONG)}…` : text);

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt>{name}</dt>
    <dd>{children}</dd>
  </div>
);
async function Said({ who, at, tz, children }: { who: string; at: Date; tz: string; children: ReactNode }) {
  const clock = await hourClock();
  return (
    <li>
      <p className="talk__by">
        <strong>{who}</strong>{" "}
        <time dateTime={at.toISOString()} title={fullDate(at, tz, clock)}>
          {brief(at, tz, clock)}
        </time>
      </p>
      {children}
    </li>
  );
}
const Messages = ({ list, tz }: { list: MessageView[]; tz: string }) => (
  <div className="talk"><ol>
    {list.map((m) => (
      <Said key={m.id} who={m.authorName} at={m.createdAt} tz={tz}>
        {m.deletedAt ? <p className="note">This message was removed.</p> : <Rich text={start(m.body)} base={3} />}
      </Said>
    ))}
  </ol></div>
);

/** What a notification is about, short enough to act on. Each kind is read as this person, by the app it belongs to. */
export async function Preview({ session, n, tz }: { session: Session; n: InboxItem; tz: string }): Promise<ReactNode> {
  try {
    return await body(session, n, tz);
  } catch (e) {
    if (e instanceof TeamError) return <p className="note">{e.message}</p>;
    throw e;
  }
}

async function body(session: Session, n: InboxItem, tz: string): Promise<ReactNode> {
  const id = n.about.id;
  const clock = await hourClock();
  switch (n.about.kind) {
    case "task": {
      const { task: t, history } = await team().tasks.get(session, id);
      const said = history.flatMap((h) => (h.type === "comment" && !h.row.deletedAt ? [h] : [])).slice(-MOST_MESSAGES);
      return (
        <>
          <dl className="facts">
            <Fact name="Status">
              <TaskMark status={t.status} /> {TASK_STATUS_LABEL[t.status]}
            </Fact>
            <Fact name="Assigned to">{t.assigneeName ?? "Nobody"}</Fact>
            {t.dueOn && <Fact name="Due">{dayLabel(t.dueOn)}{t.dueTime && ` at ${sayTime(t.dueTime, clock)}`}{t.dueTime && t.dueTz !== tz && ` (${t.dueTz})`}</Fact>}
            {t.priority > 0 && <Fact name="Priority">{PRIORITIES[t.priority]}</Fact>}
          </dl>
          {t.body && <Rich text={start(t.body)} base={3} />}
          {said.length > 0 && (
            <div className="talk"><ol>
              {said.map((h) => (
                <Said key={h.row.id} who={h.name} at={h.at} tz={tz}>
                  <Rich text={start(h.row.body)} base={3} />
                </Said>
              ))}
            </ol></div>
          )}
        </>
      );
    }
    case "thread": {
      const { messages } = await team().mail.thread(session, id);
      return (
        <>
          {messages.length > MOST_MAILS && <p className="note">The newest {MOST_MAILS} of {messages.length} messages.</p>}
          <div className="talk"><ol>
            {messages.slice(-MOST_MAILS).map((m) => (
              <Said key={m.id} who={m.from.name || m.from.address} at={m.sentAt} tz={tz}>
                <div className="mails__body">{start(splitQuote(m.text).body) || <span className="note">No text in this message.</span>}</div>
                {m.attachments.length > 0 && <p className="note">{m.attachments.map((a) => a.name).join(", ")}</p>}
              </Said>
            ))}
          </ol></div>
        </>
      );
    }
    case "channel":
      return <Messages list={(await team().chat.messages(session, id)).messages.slice(-MOST_MESSAGES)} tz={tz} />;
    case "message": {
      const { channelId, rootId } = place(n.about.href);
      const { root, replies } = await team().chat.thread(session, channelId, rootId);
      return <Messages list={[root, ...replies.slice(-MOST_MESSAGES)]} tz={tz} />;
    }
    case "event": {
      const { event: e, people } = await team().events.get(session, id);
      const last = new Date(e.endsAt.getTime() - 1);
      return (
        <>
          <dl className="facts">
            <Fact name="When">{e.allDay ? `${dayLabel(dayOf(e.startsAt, "UTC"))}${dayOf(last, "UTC") === dayOf(e.startsAt, "UTC") ? "" : ` to ${dayLabel(dayOf(last, "UTC"))}`}, all day` : `${fullDate(e.startsAt, tz, clock)} to ${dayOf(e.startsAt, tz) === dayOf(e.endsAt, tz) ? timeOnly(e.endsAt, tz, clock) : fullDate(e.endsAt, tz, clock)}`}</Fact>
            {e.location && <Fact name="Where">{e.location}</Fact>}
            {people.length > 0 && <Fact name="Who">{people.map((p) => p.name).join(", ")}</Fact>}
          </dl>
          {e.body && <Rich text={start(e.body)} base={3} />}
        </>
      );
    }
    case "note": {
      const { note, history } = await team().notes.get(session, id);
      const said = history.flatMap((h) => (h.type === "comment" && !h.row.deletedAt ? [h] : [])).slice(-MOST_MESSAGES);
      return (
        <>
          <Rich text={start(note.text)} base={3} />
          {said.length > 0 && (
            <div className="talk"><ol>
              {said.map((h) => (
                <Said key={h.row.id} who={h.name} at={h.at} tz={tz}>
                  <Rich text={start(h.row.body)} base={3} />
                </Said>
              ))}
            </ol></div>
          )}
        </>
      );
    }
    default:
      return (
        <>
          {n.about.detail && <p className="note">{n.about.detail}</p>}
          <p>{n.excerpt || "Open it to see more."}</p>
        </>
      );
  }
}

/** The channel and the thread a message's address names. */
function place(href: string): { channelId: string; rootId: string } {
  const url = new URL(href, "http://here");
  return { channelId: url.pathname.split("/")[2] ?? "", rootId: url.searchParams.get("thread") ?? "" };
}
