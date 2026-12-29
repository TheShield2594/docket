import { CHAT_SEARCH_HELP } from "@platform/team/chat-search";
import type { Metadata } from "next";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { ChatFrame, Found } from "../frame";

export const metadata: Metadata = { title: "Search messages" };

export default async function ChatSearch({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const session = await requireSession();
  const { q: asked } = await searchParams;
  const q = typeof asked === "string" ? asked.slice(0, 500) : "";
  const tz = await timeZone();
  const { messages, more } = await orNotFound(team().chat.find(session, q, tz));
  return (
    <ChatFrame session={session} current="/chat/search" title="Search messages">
      <form className="quick" role="search">
        <input type="search" name="q" aria-label="Search messages" placeholder="from:ada in:front-desk has:link lease" defaultValue={q} key={q} autoComplete="off" autoFocus />
        <button>Search</button>
      </form>
      <details className="edit" open={!q.trim()}>
        <summary>Narrow it down</summary>
        <dl className="search-help">
          {CHAT_SEARCH_HELP.map((h) => (
            <div key={h.example}>
              <dt>
                <code>{h.example}</code>
              </dt>
              <dd>{h.means}</dd>
            </div>
          ))}
        </dl>
        <p className="note">Put a name or words that belong together in quotes, such as in:&quot;Ada Lovelace&quot;.</p>
      </details>
      {messages.length > 0 && <Found messages={messages} tz={tz} label="Messages found" />}
      {more && <p className="note">These are the newest {messages.length}. Add more words, or a date, to find older ones.</p>}
      {q.trim() && messages.length === 0 && <p className="empty">No messages match that.</p>}
    </ChatFrame>
  );
}
