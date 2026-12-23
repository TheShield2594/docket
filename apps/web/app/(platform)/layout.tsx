import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Commands } from "@/components/command-palette";
import { SendLeftovers } from "@/components/leftovers";
import { Live, Nav, type NavEntry } from "@/components/shell";
import { PANE_SCRIPT, Split, SplitButton } from "@/components/split";
import { auth, currentSession, modules, team } from "@/lib/platform";
import "./platform.css";
import "@/components/command-palette.css";
import "./team.css";

export const metadata: Metadata = { title: { default: "Platform", template: "%s · Platform" }, robots: { index: false } };
export const viewport: Viewport = { themeColor: "#0e0f0f" };

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  let items: NavEntry[] = modules.nav().filter((i) => i.href !== "/assistant");
  if (session) {
    const [unread, channels, boxes, assistant] = await Promise.all([team().inbox.unread(session), team().chat.channels(session), team().mail.mailboxes(session), team().assistant.status(session)]);
    const counts: Record<string, number> = { "/inbox": unread, "/chat": channels.reduce((n, c) => n + c.unread, 0), "/mail": boxes.reduce((n, b) => n + b.unread, 0) };
    // Until an admin turns it on, only they see it's there.
    if (assistant.enabled || auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role === "admin") items = modules.nav();
    items = items.map((i) => ({ ...i, count: counts[i.href] ?? 0 }));
  }
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: PANE_SCRIPT }} />
      </head>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <div className="shell">
          <header className="side">
            <span className="side__brand">
              <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                <rect width="6" height="6" fill="currentColor" />
                <rect x="8" y="8" width="6" height="6" fill="currentColor" />
                <rect x="8.5" y=".5" width="5" height="5" fill="none" stroke="currentColor" />
              </svg>
              Platform
            </span>
            {session && <Commands />}
            {session && <SplitButton />}
            <nav aria-label="Apps">
              <Nav items={items} />
            </nav>
            <span className="side__who">{session ? <a href="/dev/sign-in">{session.user.name}</a> : <a href="/dev/sign-in">Sign in</a>}</span>
          </header>
          <main id="main" tabIndex={-1}>
            {children}
          </main>
          {session && <Split />}
        </div>
        {session && <Live />}
        {session && <SendLeftovers user={session.user.id} />}
      </body>
    </html>
  );
}
