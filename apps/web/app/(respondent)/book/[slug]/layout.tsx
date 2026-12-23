import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@platform/docket/ui/renderer.css";
import "./booking.css";

// Like a form's page: for people outside, with nothing of the platform's own around it.
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function BookingLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
