import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { Flash } from "../../flash";
import { Settings } from "./settings";

export const metadata: Metadata = { title: "Assistant settings" };

export default async function AssistantSettingsPage({ searchParams }: { searchParams: Promise<{ saved?: string }> }) {
  const session = await requireSession();
  if (auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role !== "admin") notFound();
  const settings = await orNotFound(team().assistant.settings(session));
  return (
    <SettingsFrame current="/assistant/settings">
      <p className="crumb">
        <Link href="/assistant" data-hotkey="u">
          Assistant
        </Link>
      </p>
      <h1>Assistant settings</h1>
      <Flash notice={(await searchParams).saved && `Saved. The assistant is ${settings.enabled ? "on" : "off"}.`} />
      <Settings settings={settings} key={JSON.stringify(settings)} />
    </SettingsFrame>
  );
}
