import type { Session } from "@platform/auth";
import type { Pointer, SeenBy } from "@platform/team/server";
import { auth, team } from "@/lib/platform";
import { giveTo, shareInChat, stopSharing } from "@/lib/share-actions";
import { ActionButton, ActionForm } from "./forms";
import { MentionInput } from "./mention-input";

/** One short line on who can see something, for beside its title. */
export function SeenByBadge({ seen }: { seen: SeenBy }) {
  if (seen.everyone) return <span className="seen">Everyone here can see this</span>;
  const others = [...seen.people.map((p) => p.name), ...seen.with.map((c) => c.label)].join(", ");
  const who = seen.mine ? (others ? `Private, shared with ${others}` : "Only you can see this") : `Shared with you by ${seen.owner}`;
  return <span className="seen seen--private">{who}</span>;
}

type Person = { id: string; name: string; canEdit: boolean };
/** People something was given to by name, as items of a list. */
export function People({ about, people, manage }: { about: Pointer; people: Person[]; manage: boolean }) {
  return people.map((p) => (
    <li key={p.id}>
      <span>
        {p.name}
        {!manage && <span className="linked__detail">{p.canEdit ? "can change it" : "can read it"}</span>}
      </span>
      {manage && (
        <ActionForm action={giveTo.bind(null, about)} auto key={String(p.canEdit)}>
          <input type="hidden" name="person" value={p.id} />
          <select name="to" defaultValue={p.canEdit ? "edit" : "read"} aria-label={`What ${p.name} can do`}>
            <option value="read">Can read</option>
            <option value="edit">Can change</option>
            <option value="none">Take it back</option>
          </select>
        </ActionForm>
      )}
    </li>
  ));
}
/** Gives something to one more person. */
export function GiveTo({ session, about, people }: { session: Session; about: Pointer; people: Person[] }) {
  const others = auth()
    .listWorkspaceMembers(session.workspaceId)
    .filter((m) => m.user.id !== session.user.id && !people.some((p) => p.id === m.user.id));
  if (!others.length) return null;
  return (
    <details className="edit">
      <summary>Share with someone</summary>
      <ActionForm action={giveTo.bind(null, about)} className="fields" key={people.length}>
        <label>
          Who
          <select name="person" required>
            {others.map((m) => (
              <option key={m.user.id} value={m.user.id}>
                {m.user.name}
                {m.role === "viewer" ? " (can only read things here)" : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          What they can do
          <select name="to" defaultValue="read">
            <option value="read">Read it</option>
            <option value="edit">Read and change it</option>
          </select>
        </label>
        <button>Share</button>
      </ActionForm>
    </details>
  );
}

/** Who can see something, and a way to post it in a conversation. `note` is anything the person should know before they do. */
export async function Sharing({ session, about, seen, note }: { session: Session; about: Pointer; seen: SeenBy; note?: string }) {
  const channels = seen.everyone || seen.mine ? await team().chat.channels(session) : [];
  return (
    <section className="block" aria-labelledby="seen-h">
      <h2 id="seen-h">Who can see this</h2>
      {seen.everyone ? (
        <p className="note">Everyone in the workspace.</p>
      ) : (
        <ul className="seen__list">
          <li>{seen.mine ? "You" : seen.owner}</li>
          <People about={about} people={seen.people} manage={seen.mine} />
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
      {!seen.everyone && seen.mine && ["note", "canvas"].includes(about.kind) && <GiveTo session={session} about={about} people={seen.people} />}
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
