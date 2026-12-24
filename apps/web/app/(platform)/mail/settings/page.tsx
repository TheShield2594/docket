import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton } from "@/components/forms";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Flash } from "../../flash";
import { reconnectMailbox, removeMailbox } from "../actions";
import { AddMailbox } from "./add";

export const metadata: Metadata = { title: "Mailboxes" };

export default async function MailSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { connected, problem } = await searchParams;
  const [boxes, tz] = await Promise.all([orNotFound(team().mail.mailboxes(session)), timeZone()]);
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  return (
    <div className="page page--narrow">
      <p className="crumb">
        <Link href="/mail" data-hotkey="u">
          Mail
        </Link>
      </p>
      <h1>Mailboxes</h1>
      <Flash notice={connected && "Connected. New mail arrives within a minute or so."} error={problem} />
      {boxes.length > 0 && (
        <ul className="rows">
          {boxes.map((b) => (
            <li key={b.id} className="row">
              <span className="row__main">
                <span className="row__line">
                  <strong>{b.name}</strong> · {b.address}
                </span>
                <span className="row__sub">
                  {b.ownerId ? "Only you" : "Shared with everyone"} · {b.transport === "local" ? "internal only" : b.lastError ?? (b.lastSyncAt ? `checked ${fullDate(b.lastSyncAt, tz)}` : "not checked yet")}
                </span>
              </span>
              {b.provider && (b.ownerId || role === "admin") && role !== "viewer" && (
                <ActionButton action={reconnectMailbox.bind(null, b.id)} className={b.signedOut ? undefined : "quiet"} aria-label={`Connect again: ${b.address}`}>
                  Connect again
                </ActionButton>
              )}
              {(b.ownerId || role === "admin") && role !== "viewer" && (
                <ActionButton action={removeMailbox.bind(null, b.id)} className="quiet danger" confirm={`Remove ${b.address} and its mail from here? The mail account itself isn't touched. Drafts and mail still waiting to be sent are lost, and guests invited to events from it won't hear about changes unless they're invited again from another mailbox.`}>
                  Remove
                </ActionButton>
              )}
            </li>
          ))}
        </ul>
      )}
      {role !== "viewer" && (
        <section aria-labelledby="add-h">
          <h2 id="add-h">Add a mailbox</h2>
          <AddMailbox isAdmin={role === "admin"} providers={team().mail.signInProviders()} />
        </section>
      )}
      <section aria-labelledby="how-h">
        <h2 id="how-h">How mail works here</h2>
        <ul className="plain">
          <li>Messages are shown as text. Remote images and tracking pixels never load.</li>
          <li>Reading, archiving and assigning here don&apos;t change anything in the mail account.</li>
          <li>Drafts are kept here, not in the mail account, and only you see yours, in shared mailboxes too.</li>
          <li>New mail is fetched by the mail worker about once a minute.</li>
        </ul>
      </section>
    </div>
  );
}
