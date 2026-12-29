"use client";

import { useEffect, useState } from "react";
import Link from "@/components/link";
import { isApplePhone, needsInstall } from "@/lib/install";
import { thisDeviceIs } from "@/lib/this-device";

const KEY = "phone-hint";
const dismissed = (): boolean => {
  try {
    return localStorage.getItem(KEY) === "off";
  } catch {
    return false;
  }
};

/** On an iPhone or iPad without notifications, says how to get them, until it's closed. */
export function PhoneHint({ on }: { /** They're on in this browser, as far as the server knows. */ on: boolean }) {
  const [say, setSay] = useState<"install" | "turn-on">();
  useEffect(() => {
    const d = thisDeviceIs();
    if (on || !isApplePhone(d) || dismissed()) return setSay(undefined);
    if (needsInstall(d)) setSay("install");
    else if ("Notification" in window && Notification.permission !== "denied") setSay("turn-on");
  }, [on]);
  if (!say) return null;
  return (
    <p className="flash phone-hint">
      <span>
        Want reminders on this device? <Link href="/inbox/settings#push-h">{say === "install" ? "Add Docket to your Home Screen first" : "Turn on notifications"}</Link>
      </span>
      <button
        type="button"
        className="quiet"
        onClick={() => {
          setSay(undefined);
          try {
            localStorage.setItem(KEY, "off");
          } catch {
            // Without room to keep it, it comes back next time.
          }
        }}
      >
        No thanks
      </button>
    </p>
  );
}
