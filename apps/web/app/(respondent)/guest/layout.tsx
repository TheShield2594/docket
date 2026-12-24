import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@platform/docket/ui/renderer.css";
import "./guest.css";

// For people from outside in one channel: nothing of the platform's own around it.
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function GuestLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
