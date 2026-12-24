import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton } from "@/components/forms";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { Flash } from "../../flash";
import { reconnectMailbox, removeMailbox, settleChanges, setWritesBack } from "../actions";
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
                {b.transport === "imap" && <span className="row__sub">{b.writesBack ? "Kept in step with the mail account" : "Changes made here stay here"}</span>}
                {b.stuck && (
                  <span className="form-error" role="status">
                    Changes to {b.stuck.count} {b.stuck.count === 1 ? "conversation" : "conversations"} couldn&apos;t be made in the account. {b.stuck.error}
                  </span>
                )}
              </span>
              {b.stuck && role !== "viewer" && (
                <>
                  <ActionButton action={settleChanges.bind(null, b.id, true)} aria-label={`Try the changes again: ${b.address}`}>
                    Try again
                  </ActionButton>
                  <ActionButton action={settleChanges.bind(null, b.id, false)} className="quiet" aria-label={`Leave the account as it is: ${b.address}`}>
                    Leave the account as it is
                  </ActionButton>
                </>
              )}
              {b.transport === "imap" && (b.ownerId || role === "admin") && role !== "viewer" && (
                <ActionButton
                  action={setWritesBack.bind(null, b.id, !b.writesBack)}
                  className="quiet"
                  aria-label={`${b.writesBack ? "Stop keeping in step" : "Keep in step with the account"}: ${b.address}`}
                  {...(b.writesBack ? {} : { confirm: `From now on, reading, flagging, archiving and deleting mail here will do the same in ${b.address}, and what you do there will show here. Deleting moves mail to that account's trash, which many providers empty after about 30 days. Turn this on?` })}
                >
                  {b.writesBack ? "Stop keeping in step" : "Keep in step with the account"}
                </ActionButton>
              )}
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
          <li>Reading, flagging, archiving and deleting here stay here, unless a mailbox is kept in step with its account. Then they&apos;re made there too, and what&apos;s done there shows here within a minute or so.</li>
          <li>Deleting moves mail to Trash. Nothing is deleted for good from here.</li>
          <li>Drafts are kept here, not in the mail account, and only you see yours, in shared mailboxes too.</li>
          <li>New mail is fetched by the mail worker about once a minute.</li>
        </ul>
      </section>
    </div>
  );
}
