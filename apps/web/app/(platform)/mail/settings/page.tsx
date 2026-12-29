import type { Metadata } from "next";
import Link from "@/components/link";
import { ActionButton, ActionForm } from "@/components/forms";
import { SettingsFrame } from "@/components/settings-frame";
import { fullDate } from "@/lib/dates";
import { ruleText } from "@platform/team/mail-rules";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { Flash } from "../../flash";
import { addLabel, addSnippet, reconnectMailbox, removeLabel, removeMailbox, removeRule, removeSnippet, renameLabel, setSignature, settleChanges, setWritesBack, updateSnippet } from "../actions";
import { AddMailbox } from "./add";
import { RuleForm } from "./rules";

export const metadata: Metadata = { title: "Mailboxes" };

export default async function MailSettings({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const { connected, problem } = await searchParams;
  const [boxes, labels, snippets, tz, rules] = await Promise.all([orNotFound(team().mail.mailboxes(session)), team().mail.labels(session), team().mail.snippets(session), timeZone(), team().mail.rules(session)]);
  const clock = await hourClock();
  const members = auth().listWorkspaceMembers(session.workspaceId).map((m) => ({ id: m.user.id, name: m.user.name }));
  const ruleBoxes = boxes.map((b) => ({ id: b.id, name: b.name, shared: b.ownerId === null }));
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const editableSignatures = boxes.filter((b) => b.ownerId || role === "admin");
  return (
    <SettingsFrame current="/mail/settings">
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
                  {b.ownerId ? "Only you" : "Shared with everyone"} · {b.transport === "local" ? "internal only" : b.lastError ?? (b.lastSyncAt ? `checked ${fullDate(b.lastSyncAt, tz, clock)}` : "not checked yet")}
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
      {role !== "viewer" && editableSignatures.length > 0 && (
        <section aria-labelledby="signature-h">
          <h2 id="signature-h">Signatures</h2>
          <p className="note">Added to mail written from the mailbox. Each writer can turn it off while composing. Shared mailbox signatures are edited by admins.</p>
          <div className="mail-settings__signatures">
            {editableSignatures.map((b) => (
              <ActionForm key={b.id} action={setSignature.bind(null, b.id)} className="fields">
                <label>
                  {b.name} ({b.address})
                  <textarea name="signature" rows={3} defaultValue={b.signature ?? ""} placeholder={"Ada Lovelace\nFront desk"} />
                </label>
                <button>Save signature</button>
              </ActionForm>
            ))}
          </div>
        </section>
      )}
      {role !== "viewer" && (
        <section aria-labelledby="snippets-h">
          <h2 id="snippets-h">Templates</h2>
          <p className="note">Reusable pieces of mail to drop into a message. Yours are only for you; shared templates are for everyone in the workspace.</p>
          {snippets.length > 0 && (
            <ul className="rows">
              {snippets.map((s) => (
                <li key={s.id} className="row mail-snippet">
                  <details className="edit mail-snippet__edit">
                    <summary>
                      <span className="row__main">
                        <span className="row__line">
                          <strong>{s.title}</strong>
                          {s.shortcut && <span className="count"> /{s.shortcut}</span>} <span className="kind">{s.shared ? "shared" : "only you"}</span>
                        </span>
                        {s.subject && <span className="row__sub">Subject: {s.subject}</span>}
                      </span>
                    </summary>
                    <ActionForm action={updateSnippet.bind(null, s.id)} className="fields">
                      <div className="fields__row">
                        <label>
                          Title
                          <input name="title" defaultValue={s.title} required maxLength={120} />
                        </label>
                        <label>
                          Shortcut
                          <input name="shortcut" defaultValue={s.shortcut} maxLength={40} placeholder="optional" />
                        </label>
                      </div>
                      <label>
                        Subject
                        <input name="subject" defaultValue={s.subject} maxLength={500} placeholder="Optional subject for new mail" />
                      </label>
                      <label>
                        Text
                        <textarea name="body" rows={5} defaultValue={s.body} required />
                      </label>
                      <label className="check">
                        <input type="checkbox" name="shared" defaultChecked={s.shared} /> Shared with everyone in the workspace
                      </label>
                      <button>Save template</button>
                    </ActionForm>
                  </details>
                  <ActionButton action={removeSnippet.bind(null, s.id)} className="quiet danger" confirm={`Remove the template ${s.title}${s.shared ? " for everyone" : ""}?`}>
                    Remove
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={addSnippet} reset className="fields">
            <div className="fields__row">
              <label>
                Title
                <input name="title" required maxLength={120} placeholder="Follow-up" autoComplete="off" />
              </label>
              <label>
                Shortcut
                <input name="shortcut" maxLength={40} placeholder="optional" autoComplete="off" />
              </label>
            </div>
            <label>
              Subject
              <input name="subject" maxLength={500} placeholder="Optional subject for new mail" autoComplete="off" />
            </label>
            <label>
              Text
              <textarea name="body" rows={4} required />
            </label>
            <label className="check">
              <input type="checkbox" name="shared" /> Shared with everyone in the workspace
            </label>
            <button>Add template</button>
          </ActionForm>
        </section>
      )}
      {role !== "viewer" && (
        <section aria-labelledby="labels-h">
          <h2 id="labels-h">Labels</h2>
          <p className="note">Yours are for your own mailboxes, and only you see them. Shared ones are for shared mailboxes. Labels stay here and aren&apos;t put on mail in the account.</p>
          {labels.length > 0 && (
            <ul className="rows">
              {labels.map((l) => (
                <li key={l.id} className="row">
                  <ActionForm action={renameLabel.bind(null, l.id)} className="quick row__main">
                    <input name="name" defaultValue={l.name} key={l.name} required maxLength={40} aria-label={`Name of the label ${l.name}`} autoComplete="off" />
                    <button className="quiet">Rename</button>
                  </ActionForm>
                  <span className="kind">{l.shared ? "shared" : "only you"}</span>
                  <ActionButton action={removeLabel.bind(null, l.id)} className="quiet danger" confirm={`Remove the label ${l.name}${l.shared ? " for everyone" : ""}? The mail that has it stays. Rules that use it are removed.`}>
                    Remove
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
          <ActionForm action={addLabel.bind(null, undefined, undefined)} reset className="fields">
            <label>
              New label
              <input name="name" required maxLength={40} autoComplete="off" />
            </label>
            <label className="check">
              <input type="checkbox" name="shared" /> For shared mailboxes, for everyone in the workspace
            </label>
            <button>Add label</button>
          </ActionForm>
        </section>
      )}
      {role !== "viewer" && boxes.length > 0 && (
        <section aria-labelledby="rules-h">
          <h2 id="rules-h">Rules</h2>
          <p className="note">What to do with mail as it arrives. Rules for your own mailboxes are only yours. Those for a shared mailbox are for everyone who uses it, and anyone can change them. A conversation that&apos;s already in the inbox stays there.</p>
          {rules.length > 0 && (
            <ul className="rows">
              {rules.map((r) => (
                <li key={r.id} className="row mail-snippet">
                  <details className="edit mail-snippet__edit">
                    <summary>
                      <span className="row__main">
                        <span className="row__line">{ruleText(r, (id) => labels.find((l) => l.id === id)?.name ?? "a label", (id) => members.find((m) => m.id === id)?.name ?? "someone who's left")}</span>
                        <span className="row__sub">
                          {r.mailboxName ?? "All your own mailboxes"}
                          {r.stopped && ` · Stopped, as ${r.ownerName} can't use this mailbox any more. Save it to make it yours.`}
                        </span>
                      </span>
                    </summary>
                    <RuleForm rule={r} boxes={ruleBoxes} labels={labels} members={members} />
                  </details>
                  <ActionButton action={removeRule.bind(null, r.id)} className="quiet danger" confirm={r.block ? `Stop blocking ${r.from}?` : "Remove this rule? Mail it dealt with stays as it is."}>
                    {r.block ? "Unblock" : "Remove"}
                  </ActionButton>
                </li>
              ))}
            </ul>
          )}
          <details className="edit">
            <summary>Add a rule</summary>
            <RuleForm boxes={ruleBoxes} labels={labels} members={members} />
          </details>
        </section>
      )}
      <section aria-labelledby="how-h">
        <h2 id="how-h">How mail works here</h2>
        <ul className="plain">
          <li>Mail shows as its sender laid it out, or as text. Nothing in it can run, and images from the web only load when you ask for them, as they can tell the sender you opened it.</li>
          <li>Labels and snoozing stay here. In the mail account, snoozed mail stays in the inbox.</li>
          <li>Reading, flagging, archiving and deleting here stay here, unless a mailbox is kept in step with its account. Then they&apos;re made there too, and what&apos;s done there shows here within a minute or so.</li>
          <li>Deleting moves mail to Trash. Nothing is deleted for good from here.</li>
          <li>Drafts are kept here, not in the mail account, and only you see yours, in shared mailboxes too.</li>
          <li>New mail is fetched by the mail worker about once a minute.</li>
        </ul>
      </section>
    </SettingsFrame>
  );
}
