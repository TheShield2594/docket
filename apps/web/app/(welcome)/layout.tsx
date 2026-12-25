import type { Metadata, Viewport } from "next";
import localFont from "next/font/local";
import type { ReactNode } from "react";
import "../(platform)/platform.css";
import "../(platform)/team.css";
import "../(platform)/docket/responses/inbox.css";
import "./welcome.css";

// Served from here like everything else. Schibsted Grotesk, under the licence beside it.
const grotesk = localFont({ src: "./schibsted-grotesk.woff2", weight: "400 900", variable: "--grotesk" });

export const metadata: Metadata = {
  title: "Docket",
  description: "A form builder with a shared list behind it, where each response has an owner, a stage and a history. Runs on your own server.",
  robots: { index: false },
};
export const viewport: Viewport = { themeColor: "#0e0f0f" };

/** Its own document: the front door, for people who aren't signed in. */
export default function WelcomeLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={grotesk.variable}>
      <body className="welcome">
        <a className="skip" href="#main">
          Skip to content
        </a>
        {children}
      </body>
    </html>
  );
}
