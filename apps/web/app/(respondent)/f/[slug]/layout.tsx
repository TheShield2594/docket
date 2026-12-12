import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "../../respondent.css";

// Respondent pages are a separate root layout: no platform navigation, no owner styles,
// and no product name in the page (the optional "Made with Docket" footer comes with theming).
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RespondentLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <a className="dk-skip" href="#form">
          Skip to the form
        </a>
        {children}
      </body>
    </html>
  );
}
