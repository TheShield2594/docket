import type { Theme } from "@platform/auth";
import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { CallToast } from "@/components/call-toast";
import { ClockProvider } from "@/components/clock";
import { Commands } from "@/components/command-palette";
import { SendLeftovers } from "@/components/leftovers";
import Link from "@/components/link";
import { Live, Nav, type NavEntry } from "@/components/shell";
import { PANE_SCRIPT, Split, SplitButton } from "@/components/split";
import { UndoToast } from "@/components/undo";
import { pictureUrl } from "@/lib/picture";
import { hiddenHrefs, isHidden } from "@/lib/menu";
import { accounts, auth, chosenApps, currentSession, modules, team, workspace } from "@/lib/platform";
import { hourClock } from "@/lib/time";
import { grotesk } from "../typeface";
import "./platform.css";
import "@/components/command-palette.css";
import "./team.css";

export const metadata: Metadata = {
  title: { default: "Docket", template: "%s · Docket" },
  robots: { index: false },
  // So it can go on a phone's Home Screen, which iPhones want before they show notifications.
  manifest: "/manifest.webmanifest",
  icons: { icon: "/icons/icon.svg", apple: "/icons/180.png" },
  appleWebApp: { title: "Docket", statusBarStyle: "black" },
};
const DARK = "#0e0f0f";
const LIGHT = "#fafaf8";
async function theme(): Promise<Theme> {
  const session = await currentSession();
  return (session && accounts()?.prefs(session).theme) || "dark";
}
export async function generateViewport(): Promise<Viewport> {
  const t = await theme();
  return { themeColor: t === "device" ? [{ media: "(prefers-color-scheme: light)", color: LIGHT }, { media: "(prefers-color-scheme: dark)", color: DARK }] : t === "light" ? LIGHT : DARK };
}

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  let favourites: NavEntry[] = [];
  let canEdit = false;
  let hidden: string[] = [];
  let items: NavEntry[] = modules.nav().filter((i) => i.href !== "/assistant");
  if (session) {
    const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
    canEdit = role !== "viewer";
    const [kept, unread, channels, boxes, assistant] = await Promise.all([team().favourites.list(session), team().inbox.unread(session), team().chat.channels(session), team().mail.mailboxes(session), team().assistant.status(session)]);
    const counts: Record<string, number> = { "/inbox": unread, "/chat": channels.reduce((n, c) => n + c.unread, 0), "/mail": boxes.reduce((n, b) => n + b.unread, 0) };
    // Until an admin turns it on, only they see it's there.
    if (assistant.enabled || role === "admin") items = modules.nav();
    hidden = hiddenHrefs(chosenApps(session));
    items = items.filter((i) => !isHidden(i.href, hidden)).map((i) => ({ ...i, count: counts[i.href] ?? 0 }));
    favourites = kept.map((f) => ({ label: f.icon ? `${f.icon} ${f.title}` : f.title, href: f.href }));
  }
  const { name = "Docket", logo } = workspace();
  return (
    <html lang="en" className={grotesk.variable} data-theme={await theme()} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: PANE_SCRIPT }} />
      </head>
      <body>
        <ClockProvider clock={await hourClock()}>
          <a className="skip" href="#main">
            Skip to content
          </a>
          <div className="shell">
            <header className="side">
              <span className="side__brand">
                {logo ? <img className="logo" src={pictureUrl(logo)} alt="" width={20} height={20} /> : (
                  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                    <rect width="6" height="6" fill="currentColor" />
                    <rect x="8" y="8" width="6" height="6" fill="currentColor" />
                    <rect x="8.5" y=".5" width="5" height="5" fill="none" stroke="currentColor" />
                  </svg>
                )}
                <span className="side__label">{name}</span>
              </span>
              {session && <Commands canEdit={canEdit} hidden={hidden} />}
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
                {(canEdit || hidden.length > 0) && <Nav items={[...(canEdit ? [{ label: "Trash", href: "/trash" }] : []), ...(hidden.length ? [{ label: "More apps", href: "/settings/menu" }] : [])]} />}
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
        </ClockProvider>
      </body>
    </html>
  );
}
