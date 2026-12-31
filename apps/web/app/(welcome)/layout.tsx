import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { grotesk } from "../typeface";
import "../(platform)/platform.css";
import "../(platform)/team.css";
import "./welcome.css";

export const metadata: Metadata = {
  title: "Docket",
  description: "What’s on the docket today? A collaboration platform for a team or just for you: mail, tasks, notes, files, chat, a calendar and forms, on your own server.",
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
