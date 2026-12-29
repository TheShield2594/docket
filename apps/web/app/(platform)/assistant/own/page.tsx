import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "@/components/link";
import { SettingsFrame } from "@/components/settings-frame";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { Own } from "./own";

export const metadata: Metadata = { title: "Your provider" };

export default async function OwnProviderPage() {
  const session = await requireSession();
  const { enabled, perPerson } = await team().assistant.status(session);
  if (!enabled || !perPerson) notFound();
  const own = await orNotFound(team().assistant.own(session));
  return (
    <SettingsFrame current="/assistant/own">
      <p className="crumb">
        <Link href="/assistant" data-hotkey="u">
          Assistant
        </Link>
      </p>
      <h1>Your provider</h1>
      <p>Use your own key or plan for your questions. It&apos;s only used for yours, and nobody else here can see or use it, not even an admin.</p>
      <Own own={own} key={JSON.stringify(own)} />
    </SettingsFrame>
  );
}
