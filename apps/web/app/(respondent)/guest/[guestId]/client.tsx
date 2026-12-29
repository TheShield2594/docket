"use client";

import { timeOnly } from "@platform/team/time";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";

/** In the guest's own time zone, which only their browser knows. */
export function Time({ at, day = false }: { at: string; day?: boolean }) {
  const [text, setText] = useState("");
  useEffect(() => {
    const d = new Date(at);
    const today = d.toDateString() === new Date().toDateString();
    const date = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: day ? "long" : "short" }).format(d);
    const time = timeOnly(d, Intl.DateTimeFormat().resolvedOptions().timeZone, "12");
    setText(day ? date : today ? time : `${date}, ${time}`);
  }, [at, day]);
  return <time dateTime={at}>{text}</time>;
}

/** Keeps the conversation current, and at its newest message unless they've scrolled up to read. */
export function Follow({ id, newest, children }: { id: string; newest: string | undefined; children: ReactNode }) {
  const router = useRouter();
  const box = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  useEffect(() => {
    if (newest && following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
  });
  useEffect(() => {
    let source: EventSource | null = null;
    let missed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const open = () => {
      source ??= new EventSource(`/guest/${id}/live`);
      source.onopen = () => {
        if (missed) router.refresh();
        missed = false;
      };
      source.onmessage = () => router.refresh();
      source.onerror = () => {
        missed = true;
        if (source?.readyState !== EventSource.CLOSED) return;
        // Refused: their access may be over, which the page then says.
        source = null;
        if (navigator.onLine) router.refresh();
        retry = setTimeout(() => !document.hidden && open(), 15_000);
      };
    };
    const onVisible = () => {
      if (!document.hidden) return open();
      source?.close();
      source = null;
      missed = true;
    };
    onVisible();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(retry);
      source?.close();
    };
  }, [id, router]);
  return (
    <div
      ref={box}
      className="gs__log"
      role="log"
      aria-label="Messages"
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      {children}
    </div>
  );
}
