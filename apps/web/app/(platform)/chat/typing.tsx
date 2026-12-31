"use client";

import { useEffect, useRef, useState } from "react";
import type { LiveDetail } from "@/components/shell";

/** While someone keeps typing, the others hear of it this often. */
const EVERY = 3000;
/** Without hearing of it again, they've stopped. */
const STOPS = 6000;

export function whoTypes(names: string[]): string {
  if (!names.length) return "";
  if (names.length > 3) return "Several people are typing…";
  return `${names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0]} ${names.length > 1 ? "are" : "is"} typing…`;
}

/** Says who else is writing here, and tells them when you are. Goes inside the form with the message box. */
export function Typing({ channelId, thread, last }: { channelId: string; thread?: string; /** The newest message here, and who wrote it. */ last: { id: string; by: string } | undefined }) {
  const box = useRef<HTMLParagraphElement>(null);
  const [people, setPeople] = useState<ReadonlyMap<string, { name: string; until: number }>>(new Map());

  useEffect(() => {
    const form = box.current?.closest("form");
    let told = 0;
    const typed = (e: Event) => {
      if (!(e.target instanceof HTMLTextAreaElement) || !e.target.value.trim() || Date.now() - told < EVERY) return;
      told = Date.now();
      // Nothing depends on it getting there.
      fetch("/api/chat/typing", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ channel: channelId, thread }) }).catch(() => {});
    };
    // The next message starts afresh.
    const sent = () => (told = 0);
    form?.addEventListener("input", typed);
    form?.addEventListener("submit", sent);
    return () => {
      form?.removeEventListener("input", typed);
      form?.removeEventListener("submit", sent);
    };
  }, [channelId, thread]);

  useEffect(() => {
    const heard = (e: Event) => {
      const { topic, id, data } = (e as CustomEvent<LiveDetail>).detail;
      if (topic !== "chat" || id !== channelId || !data) return;
      const said = JSON.parse(data) as { typing?: string; name: string; thread: string | null };
      if (!said.typing || said.thread !== (thread ?? null)) return;
      setPeople((now) => new Map(now).set(said.typing!, { name: said.name, until: Date.now() + STOPS }));
    };
    window.addEventListener("team-live", heard);
    return () => window.removeEventListener("team-live", heard);
  }, [channelId, thread]);

  useEffect(() => {
    if (!people.size) return;
    const next = Math.min(...[...people.values()].map((p) => p.until));
    const t = setTimeout(() => setPeople((now) => new Map([...now].filter(([, p]) => p.until > Date.now()))), Math.max(0, next - Date.now()) + 20);
    return () => clearTimeout(t);
  }, [people]);

  // They've sent it.
  const by = last?.by;
  useEffect(() => {
    if (by) setPeople((now) => (now.has(by) ? new Map([...now].filter(([id]) => id !== by)) : now));
  }, [last?.id, by]);

  return (
    <p ref={box} className="send__typing" aria-live="polite">
      {whoTypes([...people.values()].map((p) => p.name))}
    </p>
  );
}
