import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { CallToast } from "@/components/call-toast";
import { Commands } from "@/components/command-palette";
import { SendLeftovers } from "@/components/leftovers";
import Link from "@/components/link";
import { Live, Nav, type NavEntry } from "@/components/shell";
import { PANE_SCRIPT, Split, SplitButton } from "@/components/split";
import { UndoToast } from "@/components/undo";
import { auth, currentSession, modules, team } from "@/lib/platform";
import "./platform.css";
import "@/components/command-palette.css";
import "./team.css";

export const metadata: Metadata = { title: { default: "Docket", template: "%s · Docket" }, robots: { index: false } };
export const viewport: Viewport = { themeColor: "#0e0f0f" };

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  let favourites: NavEntry[] = [];
  let canEdit = false;
  let items: NavEntry[] = modules.nav().filter((i) => i.href !== "/assistant");
  if (session) {
    const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
    canEdit = role !== "viewer";
    const [kept, unread, channels, boxes, assistant] = await Promise.all([team().favourites.list(session), team().inbox.unread(session), team().chat.channels(session), team().mail.mailboxes(session), team().assistant.status(session)]);
    const counts: Record<string, number> = { "/inbox": unread, "/chat": channels.reduce((n, c) => n + c.unread, 0), "/mail": boxes.reduce((n, b) => n + b.unread, 0) };
    // Until an admin turns it on, only they see it's there.
    if (assistant.enabled || role === "admin") items = modules.nav();
    items = items.map((i) => ({ ...i, count: counts[i.href] ?? 0 }));
    favourites = kept.map((f) => ({ label: f.icon ? `${f.icon} ${f.title}` : f.title, href: f.href }));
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
              Docket
            </span>
            {session && <Commands canEdit={canEdit} />}
            {session && <SplitButton />}
            <nav aria-label="Apps">
              <Nav items={items} />
              {favourites.length > 0 && (
                <>
                  <h2 className="side__h" id="favourites-h">
                    Favourites
                  </h2>
                  <Nav items={favourites} labelledBy="favourites-h" />
                </>
              )}
              {canEdit && <Nav items={[{ label: "Trash", href: "/trash" }]} />}
            </nav>
            <span className="side__who">
              {session ? (
                <Link href="/settings" title="Your account and settings">
                  <Avatar {...session.user} />
                  <span className="side__label">{session.user.name}</span>
                </Link>
              ) : (
                <a href="/sign-in">Sign in</a>
              )}
            </span>
          </header>
          <main id="main" tabIndex={-1}>
            {children}
          </main>
          {session && <Split />}
        </div>
        {session && <Live />}
        {session && <UndoToast />}
        {session && team().calls.offered && <CallToast />}
        {session && <SendLeftovers user={session.user.id} />}
      </body>
    </html>
  );
}
