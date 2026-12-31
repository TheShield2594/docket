import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { cleanupText, lastCleanup, type CleanupCounts } from "@platform/docket/server";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { accounts, auth, db, docketMail, team } from "@/lib/platform";

export const metadata: Metadata = { title: "Server" };

/** What's set up in the server's own settings. Only shown here: they hold secrets, and need a restart. */
export default async function ServerPage() {
  const session = await requireSession();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "admin") notFound();
  const { calls, notices, mail, calendars } = team();
  const names = (list: { name: string }[]) => list.map((p) => p.name).join(" and ");
  const parts = [
    { name: "Accounts with passwords", on: !!accounts(), what: "Off means the development sign-in, which isn't for real use.", doc: "docs/docker.md" },
    { name: "Mail from the platform", on: !!docketMail(), what: "Invitations, forgotten passwords, receipts for form responses, and the daily email of notifications.", doc: "docs/platform-mail.md" },
    { name: "Notifications in browsers", on: !!notices.offered.push, what: "While the app is closed.", doc: "docs/notifications.md" },
    { name: "Calls", on: calls.offered, what: "Through a LiveKit server you run.", doc: "docs/calls.md" },
    { name: "Mail sign-in", on: mail.signInProviders().length > 0, what: names(mail.signInProviders()) || "Connecting Google and Microsoft mail without a password kept here.", doc: "docs/mail-sign-in.md" },
    { name: "Calendar sign-in", on: calendars.providers().length > 0, what: names(calendars.providers()) || "Connecting Google and Outlook calendars.", doc: "docs/mail-sign-in.md" },
  ];
  const cleanup = await lastCleanup(db());
  // It runs every hour.
  const late = !cleanup?.finishedAt || Date.now() - cleanup.finishedAt.getTime() > 3 * 3_600_000;
  return (
    <SettingsFrame current="/settings/server">
      <h1>Server</h1>
      <p>These are set in the server&apos;s .env file, not here, by whoever runs it. Restart it after a change. The guides are in Docket&apos;s code.</p>
      <ul className="rows">
        {parts.map((p) => (
          <li key={p.name} className="row">
            <span className="row__main">
              {p.name}
              <span className="row__sub server__what">
                {p.what} {!p.on && <>See {p.doc}.</>}
              </span>
            </span>
            <span className="kind">{p.on ? "on" : "off"}</span>
          </li>
        ))}
      </ul>
      <h2>Clean-up</h2>
      <p className="note">Every hour, the worker deletes form responses past their form&apos;s time limit, unfinished ones whose link has run out, and uploads that were never sent.</p>
      <ul className="rows">
        <li className="row">
          <span className="row__main">
            {cleanup?.finishedAt ? (
              <>
                Last finished <time dateTime={cleanup.finishedAt.toISOString()}>{cleanup.finishedAt.toISOString().slice(0, 16).replace("T", " ")} UTC</time>
              </>
            ) : (
              "It hasn't run yet"
            )}
            <span className="row__sub server__what">
              {cleanup?.error ? "The last one went wrong. The worker's log says how." : late ? "Check that the worker is running. See docs/clean-up.md." : `It ${cleanupText(cleanup!.result as unknown as CleanupCounts)}.`}
            </span>
          </span>
          <span className="kind">{cleanup?.error ? "failed" : late ? "late" : "on time"}</span>
        </li>
      </ul>
    </SettingsFrame>
  );
}
