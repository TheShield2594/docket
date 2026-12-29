import type { Metadata } from "next";
import { SettingsFrame } from "@/components/settings-frame";
import { requireSession } from "@/lib/guard";
import { auth } from "@/lib/platform";

export const metadata: Metadata = { title: "Take your data" };

export default async function ExportPage() {
  const session = await requireSession();
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  return (
    <SettingsFrame current="/settings/export" className="settings">
      <h1>Take your data</h1>
      <p>One zip file with everything you can see here, in formats other programs open:</p>
      <ul>
        <li>Notes as Markdown, and the words in canvases</li>
        <li>Tasks, contacts, companies, databases and the calendar as spreadsheets</li>
        <li>Chat, including your direct messages and private channels</li>
        <li>Files, in their folders</li>
        {role !== "viewer" && <li>Responses to forms</li>}
      </ul>
      <p className="note">Mail isn&apos;t in it, as it&apos;s still with your mail provider. Comments, drawings and older versions of files aren&apos;t either. Take care of it: it may hold other people&apos;s private messages to you.</p>
      <p>
        <a className="button" href="/api/export" download>
          Download everything
        </a>
      </p>
      {role === "admin" && (
        <p className="note">This isn&apos;t a backup to restore from, and leaves out what&apos;s private to other people. For a full backup of the server, see docs/docker.md in Docket&apos;s code.</p>
      )}
    </SettingsFrame>
  );
}
