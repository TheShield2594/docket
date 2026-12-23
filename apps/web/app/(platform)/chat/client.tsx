"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, type ReactNode } from "react";
import { readChannel } from "./actions";

/** Scrolls to the newest message, and stays there as more arrive unless you've scrolled up to read. */
export function Stream({ children, newest }: { children: ReactNode; newest: string | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [newest]);
  return (
    <div
      ref={box}
      className="stream"
      tabIndex={0}
      role="log"
      aria-label="Messages"
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      {children}
    </div>
  );
}

export function ReadUpTo({ channelId, newest, seen }: { channelId: string; newest: string | undefined; seen: string[] }) {
  const router = useRouter();
  const key = `${channelId}:${seen.join()}`;
  const latest = useRef({ newest, seen });
  latest.current = { newest, seen };
  useEffect(() => {
    const go = async () => {
      if (document.hidden) return;
      if (await readChannel(channelId, latest.current.newest, latest.current.seen).catch(() => false)) router.refresh();
    };
    void go();
    const onVisible = () => void go();
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [key, channelId, router]);
  return null;
}
