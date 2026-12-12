import type { Metadata } from "next";
import type { ReactNode } from "react";
import { currentSession, modules } from "@/lib/platform";
import "./platform.css";

export const metadata: Metadata = { title: { default: "Platform", template: "%s · Platform" }, robots: { index: false } };

export default async function PlatformLayout({ children }: { children: ReactNode }) {
  const session = await currentSession();
  return (
    <html lang="en">
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <header className="top">
          <span className="top__brand">Platform</span>
          <nav aria-label="Apps">
            <ul>
              {modules.nav().map((item) => (
                <li key={item.href}>
                  <a href={item.href}>{item.label}</a>
                </li>
              ))}
            </ul>
          </nav>
          <span className="top__who">{session ? session.user.name : <a href="/dev/sign-in">Sign in</a>}</span>
        </header>
        <main id="main">{children}</main>
      </body>
    </html>
  );
}
