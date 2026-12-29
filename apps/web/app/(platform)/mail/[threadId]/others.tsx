"use client";

import { useEffect, useState } from "react";

type Doing = "looking" | "writing" | "gone";
interface Other {
  who: string;
  name: string;
  doing: Doing;
  heard: number;
}
/** Said again this often, and forgotten after a few of those without a word. */
const EVERY = 25_000;
const FORGOTTEN = 70_000;
/** An open answer has this on it. */
export const ANSWERING = "data-answering";

/** Says who else has this conversation open, and who's writing an answer, so two people don't both send one. */
export function Others({ threadId, me }: { threadId: string; me: string }) {
  const [others, setOthers] = useState<Record<string, Other>>({});

  useEffect(() => {
    const known = new Map<string, Other>();
    const show = () => setOthers(Object.fromEntries(known));
    /** Someone can have it open in two tabs, and closing one leaves the other. */
    const tab = Math.random().toString(36).slice(2);
    let said: Doing = "gone";
    const say = (doing: Doing) => {
      said = doing;
      // It's only a courtesy, so nothing is said if it fails.
      void fetch(`/api/mail/threads/${threadId}/here`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ doing, tab }), keepalive: true }).catch(() => {});
    };
    const now = (): Doing => (document.hidden ? "gone" : document.querySelector(`[${ANSWERING}]`) ? "writing" : "looking");
    const onLive = (e: Event) => {
      const { topic, id, data } = (e as CustomEvent<{ topic: string; id?: string; data?: string }>).detail;
      if (topic !== "mail" || id !== threadId || data === undefined) return;
      const { who, name, doing, tab: theirs } = JSON.parse(data) as { who: string; name: string; doing: Doing; tab: string };
      if (who === me) return;
      const key = `${who} ${theirs}`;
      const isNew = !known.has(key);
      if (doing === "gone") known.delete(key);
      else {
        known.set(key, { who, name, doing, heard: Date.now() });
        // They've only just come, so they don't know we're here.
        if (isNew && now() !== "gone") say(now());
      }
      show();
    };
    const check = setInterval(() => {
      if (now() !== said) say(now());
      const before = known.size;
      for (const [key, o] of known) if (Date.now() - o.heard > FORGOTTEN) known.delete(key);
      if (known.size !== before) show();
    }, 1_500);
    const again = setInterval(() => now() !== "gone" && say(now()), EVERY);
    const onOpen = () => say(now());
    const onHide = () => say("gone");
    window.addEventListener("team-live", onLive);
    window.addEventListener("team-live-open", onOpen);
    window.addEventListener("pagehide", onHide);
    say(now());
    return () => {
      clearInterval(check);
      clearInterval(again);
      window.removeEventListener("team-live", onLive);
      window.removeEventListener("team-live-open", onOpen);
      window.removeEventListener("pagehide", onHide);
      say("gone");
    };
  }, [threadId, me]);

  // Each person once, and writing if they are in any of their tabs.
  const all = [...new Map(Object.values(others).sort((a, b) => Number(a.doing === "writing") - Number(b.doing === "writing")).map((o) => [o.who, o])).values()];
  const list = (doing: Doing) => new Intl.ListFormat("en-GB").format(all.filter((o) => o.doing === doing).map((o) => o.name));
  const [writing, looking] = [list("writing"), list("looking")];
  const n = (doing: Doing) => all.filter((o) => o.doing === doing).length;
  return (
    <p className="mail-others" role="status">
      {writing && (
        <span className="is-urgent">
          {writing} {n("writing") === 1 ? "is" : "are"} writing an answer.
        </span>
      )}{" "}
      {looking && (
        <span>
          {looking} {n("looking") === 1 ? "is" : "are"} looking at this too.
        </span>
      )}
    </p>
  );
}
