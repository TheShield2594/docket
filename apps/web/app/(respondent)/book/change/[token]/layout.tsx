import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import "@platform/docket/ui/renderer.css";
import "../../[slug]/booking.css";

// Like the page it was booked on. The address is the key to the booking, so it goes nowhere else.
export const metadata: Metadata = { robots: { index: false, follow: false }, referrer: "no-referrer" };
export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function BookingLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>{children}</body>
    </html>
  );
}
