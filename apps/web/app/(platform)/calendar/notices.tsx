"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { ActionButton } from "@/components/forms";
import type { View } from "@/lib/calendar-grid";
import { switchZone } from "./actions";

const keep = (name: string, value: string) => (document.cookie = `${name}=${encodeURIComponent(value)}; path=/; max-age=31536000; samesite=lax`);
const plain = (tz: string) => tz.replaceAll("_", " ");

/** The calendar opens the way it was last looked at. */
export function Remember({ view }: { view: View }) {
  useEffect(() => void keep("calendar_view", view), [view]);
  return null;
}

/** Someone who travels sees times where they are at once. What they set for themselves only moves if they say so. */
export function ZoneNotice({ tz, was }: { tz: string; was: string[] }) {
  const router = useRouter();
  return (
    <div className="flash inline" role="status">
      <span>
        Times are shown in {plain(tz)} time, where you are now. Your booking hours and reminders still go by {was.map(plain).join(" and ")}.
      </span>
      <ActionButton action={switchZone.bind(null, tz)}>Use {plain(tz)} for those too</ActionButton>
      <button
        type="button"
        className="quiet"
        onClick={() => {
          keep("zone_kept", tz);
          router.refresh();
        }}
      >
        Keep them
      </button>
    </div>
  );
}
