import { TeamError, type GuestPage, type GuestSaid } from "@platform/team/server";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import { Rich } from "@/components/rich";
import { team } from "@/lib/platform";
import { say, unsay } from "../actions";
import { guestSecret } from "../shared";
import { Follow, Time } from "./client";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Conversation" };
type Props = { params: Promise<{ guestId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> };

function Said({ m, guestId, replyHref }: { m: GuestSaid; guestId: string; replyHref?: string }) {
  if (!m.text) return <p className="dk-hint gs__msg">This message was deleted.</p>;
  return (
    <div className="gs__msg">
      <p className="gs__by">
        <strong>{m.by}</strong>
        {m.guest && <span> (guest)</span>} <Time at={m.at} />
        {m.edited && <span> edited</span>}
      </p>
      <Rich text={m.text} base={3} outside />
      <div className="gs__tools">
        {replyHref && <a href={replyHref}>Reply</a>}
        {m.mine && (
          <ActionButton action={unsay.bind(null, guestId, m.id)} confirm="Delete this message for everyone?">
            Delete
          </ActionButton>
        )}
      </div>
    </div>
  );
}

export default async function GuestChannel({ params, searchParams }: Props) {
  const { guestId } = await params;
  const { before, reply } = await searchParams;
  const older = typeof before === "string" ? before : undefined;
  let page: GuestPage;
  try {
    page = await team().guests.read(guestId, await guestSecret(), older);
  } catch (e) {
    if (!(e instanceof TeamError)) throw e;
    return (
      <div className="dk-root">
        <main className="dk-main">
          <h1>You can&apos;t open this</h1>
          <p>{e.message}</p>
        </main>
      </div>
    );
  }
  const to = page.messages.find((m) => m.id === reply);
  const here = `/guest/${guestId}`;
  return (
    <div className="dk-root gs">
      <header className="dk-header gs__head">
        <h1>#{page.channel}</h1>
        <p className="dk-hint">
          {page.topic && `${page.topic}. `}You&apos;re here as {page.name}, a guest, until <Time at={page.expiresAt} day />.
        </p>
      </header>
      <Follow id={guestId} newest={older ? undefined : (page.messages.at(-1)?.id ?? "none")}>
        {page.more && (
          <p>
            <a href={`${here}?before=${page.messages[0]?.id ?? ""}`}>Older messages</a>
          </p>
        )}
        {page.messages.length === 0 && <p className="dk-hint">Nothing&apos;s been said here since you were invited.</p>}
        {page.messages.map((m) => (
          <article key={m.id} aria-label={m.by}>
            <Said m={m} guestId={guestId} replyHref={`${here}?${new URLSearchParams({ ...(older ? { before: older } : {}), reply: m.id })}#say`} />
            {m.replies.length > 0 && (
              <div className="gs__replies">
                {m.replies.map((r) => (
                  <Said key={r.id} m={r} guestId={guestId} />
                ))}
              </div>
            )}
          </article>
        ))}
        {older && (
          <p>
            <a href={here}>Back to the newest messages</a>
          </p>
        )}
      </Follow>
      {(!older || to) && (
        <ActionForm action={say.bind(null, guestId, to?.id)} reset className="gs__send" id="say" key={to?.id ?? ""}>
          {to && (
            <p className="gs__by">
              Replying to {to.by}. <a href={here}>Write to everyone instead</a>
            </p>
          )}
          <label className="dk-label" htmlFor="body">
            {to ? "Reply" : `Message #${page.channel}`}
          </label>
          <textarea className="dk-input" id="body" name="body" rows={2} required maxLength={5000} autoFocus={!!to} />
          <button className="dk-button">{to ? "Reply" : "Send"}</button>
        </ActionForm>
      )}
    </div>
  );
}
