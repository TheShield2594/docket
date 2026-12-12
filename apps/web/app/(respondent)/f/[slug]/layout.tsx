import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@platform/docket/ui/renderer.css";

// Respondent pages are a separate root layout: no platform navigation and no owner styles.
// The product name appears only in the optional "Made with Docket" footer.
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RespondentLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
