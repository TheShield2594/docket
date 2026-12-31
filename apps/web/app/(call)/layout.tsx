import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { grotesk } from "../typeface";
import "../(platform)/platform.css";
import "../(platform)/team.css";
import "./call.css";

export const metadata: Metadata = { title: { default: "Call", template: "%s · Docket" }, robots: { index: false } };
export const viewport: Viewport = { themeColor: "#0e0f0f" };

/** Its own document, not part of the shell: only pages under /call may use the camera and microphone. */
export default function CallLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={grotesk.variable}>
      <body>
        <main id="main" className="call">
          {children}
        </main>
      </body>
    </html>
  );
}
