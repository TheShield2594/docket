import type { Session } from "@platform/auth";
import type { Pointer, SeenBy } from "@platform/team/server";
import { team } from "@/lib/platform";
import { shareInChat, stopSharing } from "@/lib/share-actions";
import { ActionButton, ActionForm } from "./forms";
import { MentionInput } from "./mention-input";

/** One short line on who can see something, for beside its title. */
export function SeenByBadge({ seen }: { seen: SeenBy }) {
  if (seen.everyone) return <span className="seen">Everyone here can see this</span>;
  const others = seen.with.map((c) => c.label).join(", ");
  const who = seen.mine ? (others ? `Private, shared with ${others}` : "Only you can see this") : `Shared with you by ${seen.owner}`;
  return <span className="seen seen--private">{who}</span>;
}

/** Who can see something, and a way to post it in a conversation. `note` is anything the person should know before they do. */
export async function Sharing({ session, about, seen, note }: { session: Session; about: Pointer; seen: SeenBy; note?: string }) {
  const channels = seen.everyone || seen.mine ? (await team().chat.channels(session)).filter((c) => !c.archivedAt) : [];
  return (
    <section className="block" aria-labelledby="seen-h">
      <h2 id="seen-h">Who can see this</h2>
      {seen.everyone ? (
        <p className="note">Everyone in the workspace.</p>
      ) : (
        <ul className="seen__list">
          <li>{seen.mine ? "You" : seen.owner}</li>
          {seen.with.map((c) => (
            <li key={c.channelId}>
              <span>
                {c.label}
                <span className="linked__detail">
                  {c.people.join(", ")}
                  {c.open && ", and anyone who joins"}
                </span>
              </span>
              {seen.mine && (
                <ActionButton action={stopSharing.bind(null, about, c.channelId)} className="quiet" aria-label={`Stop sharing with ${c.label}`}>
                  Stop
                </ActionButton>
              )}
            </li>
          ))}
          {seen.more && <li>People in other conversations</li>}
        </ul>
      )}
      {channels.length > 0 && (
        <details className="edit">
          <summary>Share in a channel or message</summary>
          <ActionForm action={shareInChat.bind(null, about)} className="fields">
            <label>
              Where
              <select name="channel" required>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.type === "dm" ? c.label : `#${c.name}${c.type === "private" ? " (private)" : ""}`}
                  </option>
                ))}
              </select>
            </label>
            <MentionInput name="body" label="Say something" showLabel rows={2} />
            {!seen.everyone && <p className="note">The people in it can read this for as long as they&apos;re in it, but not change it. Anyone who can open the conversation sees its title. {note}</p>}
            <button>Share</button>
          </ActionForm>
        </details>
      )}
    </section>
  );
}
