import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { ActionForm } from "@/components/forms";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { Flash } from "../../flash";
import { saveGitHub } from "./actions";

export const metadata: Metadata = { title: "GitHub" };

export default async function GitHubSettings({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const session = await requireSession();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "admin") notFound();
  const s = await orNotFound(team().github.settings(session));
  return (
    <SettingsFrame current="/tasks/github">
      <p className="crumb">
        <Link href="/tasks" data-hotkey="u">
          Tasks
        </Link>
      </p>
      <h1>GitHub</h1>
      <p>Links to GitHub pull requests in tasks, notes, chat and elsewhere show how the pull request is going.</p>
      <Flash notice={(await searchParams).saved && `Saved. This is ${s.enabled ? "on" : "off"}.`} />
      {s.enabled && s.lastError && (
        <p className="form-error" role="alert">
          {s.lastError}
        </p>
      )}
      <ActionForm action={saveGitHub} className="fields" key={JSON.stringify(s)}>
        <label className="check">
          <input type="checkbox" name="enabled" defaultChecked={s.enabled} /> Show how pull requests are going
        </label>
        <p className="note">While it&apos;s off, GitHub is never contacted. While it&apos;s on, GitHub is asked about the pull requests people here link to, and nothing else is sent. Turning it off forgets the token and what was read.</p>
        <label>
          Access token
          <input name="token" type="password" autoComplete="off" placeholder={s.hasToken ? "Saved. Leave empty to keep it." : ""} />
        </label>
        <p className="note">
          Make a fine-grained token with read-only access to pull requests, checks and commit statuses, for only the repositories you want. It&apos;s kept encrypted. Everyone in this workspace can see the title and state of any pull request it can read. Without one, only public repositories work, and they&apos;re
          checked every half hour or so.
        </p>
        {s.hasToken && (
          <label className="check">
            <input type="checkbox" name="forget" /> Forget the saved token
          </label>
        )}
        <label className="check">
          <input type="checkbox" name="complete" defaultChecked={s.completeOnMerge} /> Mark a task done when its pull requests are merged
        </label>
        <p className="note">That&apos;s the ones added to it or linked in its description. If there are several, it&apos;s once none of them is still open.</p>
        <button className="button--primary">Save</button>
      </ActionForm>
    </SettingsFrame>
  );
}
