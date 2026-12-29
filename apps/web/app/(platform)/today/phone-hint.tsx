"use client";

import { useEffect, useState } from "react";
import Link from "@/components/link";
import { isApplePhone, needsInstall } from "@/lib/install";
import { thisDeviceIs } from "@/lib/this-device";

const KEY = "phone-hint";

/** On an iPhone or iPad without notifications, says how to get them, until it's closed. */
export function PhoneHint() {
  const [say, setSay] = useState<"install" | "turn-on">();
  useEffect(() => {
    const d = thisDeviceIs();
    if (!isApplePhone(d) || localStorage.getItem(KEY) === "off") return;
    if (needsInstall(d)) setSay("install");
    else if ("Notification" in window && Notification.permission === "default") setSay("turn-on");
  }, []);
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
          localStorage.setItem(KEY, "off");
          setSay(undefined);
        }}
      >
        No thanks
      </button>
    </p>
  );
}
