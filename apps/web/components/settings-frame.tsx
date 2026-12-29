import { RANK, type Role } from "@platform/auth";
import type { ReactNode } from "react";
import { requireSession } from "@/lib/guard";
import { hiddenHrefs, isHidden } from "@/lib/menu";
import { auth, chosenApps, team } from "@/lib/platform";
import Link from "./link";

type Entry = { href: string; label: string; least?: Role };
const YOURS: Entry[] = [
  { href: "/settings", label: "Your account" },
  { href: "/settings/look", label: "Look and time" },
  { href: "/settings/menu", label: "Apps in your menu" },
  { href: "/inbox/settings", label: "Notifications" },
  { href: "/mail/settings", label: "Mail" },
  { href: "/calendar/settings", label: "Calendar" },
  { href: "/calendar/booking", label: "Booking pages", least: "editor" },
  { href: "/settings/export", label: "Take your data" },
];
const OWN_PROVIDER: Entry = { href: "/assistant/own", label: "Your AI provider" };
const TEAM: Entry[] = [
  { href: "/settings/workspace", label: "Workspace", least: "admin" },
  { href: "/settings/people", label: "People" },
  { href: "/contacts/fields", label: "Contact fields", least: "editor" },
  { href: "/assistant/settings", label: "AI assistant", least: "admin" },
  { href: "/tasks/github", label: "GitHub", least: "admin" },
  { href: "/settings/server", label: "Server", least: "admin" },
];

/** These matter whether or not their app is in the menu. */
const ALWAYS = ["/inbox/settings", "/assistant/settings", "/assistant/own"];

/** A page of settings, beside a list of all of them, wherever in the app it belongs. Only those the person can open. */
export async function SettingsFrame({ current, className, children }: { current: string; className?: string; children: ReactNode }) {
  const session = await requireSession();
  const { role } = auth().requireWorkspaceRole(session, session.workspaceId, "viewer");
  const { enabled, perPerson } = await team().assistant.status(session);
  const hidden = hiddenHrefs(chosenApps(session));
  const list = (title: string, entries: Entry[]) => (
    <>
      <h2>{title}</h2>
      <ul>
        {entries
          .filter((e) => RANK[role] >= RANK[e.least ?? "viewer"] && (e.href === current || ALWAYS.includes(e.href) || !isHidden(e.href, hidden)))
          .map((e) => (
            <li key={e.href}>
              <Link href={e.href} aria-current={e.href === current ? "page" : undefined}>
                {e.label}
              </Link>
            </li>
          ))}
      </ul>
    </>
  );
  return (
    <div className="with-aside">
      <nav className="aside" aria-label="Settings">
        {list("Yours", enabled && perPerson ? [...YOURS, OWN_PROVIDER] : YOURS)}
        {list("Workspace", TEAM)}
      </nav>
      <div className={`page page--narrow ${className ?? ""}`}>{children}</div>
    </div>
  );
}
