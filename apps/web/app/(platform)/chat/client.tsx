"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { readChannel } from "./actions";

/** Scrolls to the newest message, and stays there as more arrive unless you've scrolled up to read. With `at`, it starts at that message instead. */
export function Stream({ children, newest, at }: { children: ReactNode; newest: string | undefined; at?: string | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    const el = box.current;
    const m = at && el?.querySelector<HTMLElement>(`[data-message="${CSS.escape(at)}"]`);
    if (!el || !m) return;
    following.current = false;
    // Only this box moves, not the page around it.
    el.scrollTop += m.getBoundingClientRect().top - el.getBoundingClientRect().top - (el.clientHeight - m.offsetHeight) / 3;
  }, [at]);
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

/** Copies the address of a message. Whoever opens it still has to be allowed to read it. */
export function CopyLink({ path }: { path: string }) {
  const [said, setSaid] = useState("");
  const copy = async () => {
    const url = `${location.origin}${path}`;
    try {
      await navigator.clipboard.writeText(url);
      setSaid("Link copied.");
    } catch {
      // Browsers only allow it over HTTPS, or on localhost.
      window.prompt("Copy this link:", url);
    }
  };
  return (
    <>
      <button type="button" className="linky" onClick={() => void copy()}>
        Copy link
      </button>
      <span className="note" role="status">
        {said}
      </span>
    </>
  );
}
