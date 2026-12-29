import { hourClock } from "@/lib/time";
import type { Session } from "@platform/auth";
import type { FoundMessage } from "@platform/team/server";
import { plainText } from "@platform/team/text";
import type { ReactNode } from "react";
import Link from "@/components/link";
import { brief, fullDate } from "@/lib/dates";
import { auth, team } from "@/lib/platform";
import { ChatSidebar } from "./sidebar";

/** A page in Chat that isn't a conversation, with the conversations beside it. */
export async function ChatFrame({ session, current, title, children }: { session: Session; current: string; title: string; children: ReactNode }) {
  const channels = await team().chat.channels(session);
  return (
    <div className="chat">
      <ChatSidebar channels={channels} current={current} members={auth().listWorkspaceMembers(session.workspaceId)} session={session} canCreate={auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "viewer"} />
      <section className="chat__main chat__page" aria-labelledby="chat-h">
        <h1 id="chat-h">{title}</h1>
        {children}
      </section>
    </div>
  );
}

/** Messages from anywhere in Chat. Each opens where it was said. */
export async function Found({ messages, tz, label, tools }: { messages: FoundMessage[]; tz: string; label: string; tools?: (m: FoundMessage) => ReactNode }) {
  const clock = await hourClock();
  return (
    <ul className="rows" aria-label={label}>
      {messages.map((m) => (
        <li key={m.id} className="row" data-row>
          <Link href={m.href} className="row__main">
            <span className="row__sub">
              {m.authorName} in {m.where}
              {m.parentId && ", in a thread"}
            </span>
            <span className="row__line">{plainText(m.body, 240)}</span>
          </Link>
          {m.isPrivate && <span className="kind">private</span>}
          <time dateTime={m.createdAt.toISOString()} title={fullDate(m.createdAt, tz, clock)}>
            {brief(m.createdAt, tz, clock)}
          </time>
          {tools?.(m)}
        </li>
      ))}
    </ul>
  );
}
