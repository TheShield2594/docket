import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { grotesk } from "../typeface";
import "../(platform)/platform.css";
import "./legal.css";

export const metadata: Metadata = {
  title: { default: "Docket", template: "%s · Docket" },
};
export const viewport: Viewport = { themeColor: "#0e0f0f" };

/** Public legal pages: their own document, without a session or the signed-in shell. */
export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={grotesk.variable}>
      <body>
        <a className="skip" href="#main">
          Skip to content
        </a>
        <main id="main" className="legal">
          {children}
        </main>
      </body>
    </html>
  );
}
