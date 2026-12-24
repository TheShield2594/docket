"use client";

import { useEffect } from "react";
import { sendLeftovers } from "@/lib/unsent";

/** Sends edits made offline in pages that have since been closed, now and whenever the connection is back. */
export function SendLeftovers({ user }: { user: string }) {
  useEffect(() => {
    // The other half of a split window does this already.
    if (window.parent !== window) return;
    const send = () => void sendLeftovers(user);
    send();
    window.addEventListener("online", send);
    return () => window.removeEventListener("online", send);
  }, [user]);
  return null;
}
