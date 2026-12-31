"use client";

import { useRouter } from "next/navigation";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { reach } from "@/components/forms";
import { markUnread, readChannel } from "./actions";

/** Said by "Mark unread": the message it was, or null if that didn't work. */
const UNREAD = "chat-unread";
/** Coming back to the page brings what was missed within this time. Later messages are seen as they arrive. */
const CATCH_UP = 5000;
const FirstNew = createContext<string | undefined>(undefined);
/** The line above the first message someone hasn't read, or above a link to several that aren't shown. */
export function NewLine({ id }: { id: string | string[] }) {
  const first = useContext(FirstNew);
  return first && (Array.isArray(id) ? id.includes(first) : id === first) ? <p className="newline">New</p> : null;
}

/**
 * Scrolls to the newest message, and stays there as more arrive unless you've scrolled up to read. Then it says that there are
 * new ones. What you send yourself (`mine`) always comes into sight. With `at`, it starts at that message instead.
 * `unread` is the first message not read before. The line above it stays while you're here, though by then it has been read.
 */
export function Stream({ children, newest, mine = false, at, unread }: { children: ReactNode; newest: string | undefined; mine?: boolean | undefined; at?: string | undefined; unread?: string | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  const inside = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const last = useRef(newest);
  const [missed, setMissed] = useState(false);
  const [line, setLine] = useState(unread);
  const shown = useRef(line);
  shown.current = line;
  /** Where the line was before something was marked unread, for when that doesn't work. */
  const before = useRef<string | undefined>(undefined);
  const away = useRef(false);
  /** The line is for what came while scrolled up, or was there at the start, and hasn't been passed yet. */
  const held = useRef(!!unread);
  const toEnd = () => {
    held.current = false;
    following.current = true;
    setMissed(false);
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  };
  useEffect(() => {
    const el = box.current;
    const m = at && el?.querySelector<HTMLElement>(`[data-message="${CSS.escape(at)}"]`);
    if (!el || !m) return;
    following.current = false;
    // Only this box moves, not the page around it.
    el.scrollTop += m.getBoundingClientRect().top - el.getBoundingClientRect().top - (el.clientHeight - m.offsetHeight) / 3;
  }, [at]);
  useEffect(() => {
    // IDs go up with time. After the last message is deleted, the one before it isn't new.
    const more = !!newest && newest > (last.current ?? "");
    last.current = newest;
    if (more && mine) setLine(undefined);
    if (following.current || (more && mine)) toEnd();
    else if (more) setMissed(true);
  }, [newest, mine]);
  useEffect(() => {
    // Pictures take up their room once they've loaded, and so do reactions once they're there.
    const watch = new ResizeObserver(() => {
      if (following.current && box.current) box.current.scrollTop = box.current.scrollHeight;
    });
    watch.observe(inside.current!);
    watch.observe(box.current!);
    return () => watch.disconnect();
  }, []);
  useEffect(() => {
    // From the first new message on, if they don't all fit.
    const el = box.current!;
    const first = at ? null : el.querySelector(".newline");
    const above = first ? el.getBoundingClientRect().top - first.getBoundingClientRect().top : 0;
    if (above <= 0) return;
    following.current = false;
    held.current = true;
    el.scrollTop -= above + el.clientHeight / 6;
    setMissed(true);
    // Only when it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    if (!unread || !(away.current || (!following.current && !held.current))) return;
    held.current = !following.current;
    away.current = false;
    setLine(unread);
  }, [unread]);
  useEffect(() => {
    let back: ReturnType<typeof setTimeout> | undefined;
    const looked = () => {
      clearTimeout(back);
      if (document.hidden) away.current = true;
      else back = setTimeout(() => (away.current = false), CATCH_UP);
    };
    const marked = (e: Event) => {
      const id = (e as CustomEvent<string | null>).detail;
      if (!id) return setLine(before.current);
      before.current = shown.current;
      if (box.current?.querySelector(`[data-message="${CSS.escape(id)}"]`)) setLine(id);
    };
    document.addEventListener("visibilitychange", looked);
    window.addEventListener(UNREAD, marked);
    return () => {
      clearTimeout(back);
      document.removeEventListener("visibilitychange", looked);
      window.removeEventListener(UNREAD, marked);
    };
  }, []);
  return (
    <div className="stream__box">
      <div
        ref={box}
        className="stream"
        tabIndex={0}
        role="log"
        aria-label="Messages"
        onScroll={(e) => {
          const el = e.currentTarget;
          following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          if (!following.current) return;
          held.current = false;
          setMissed(false);
        }}
      >
        <div ref={inside}>
          <FirstNew value={line}>{children}</FirstNew>
        </div>
      </div>
      {missed && (
        <button type="button" className="stream__new" onClick={toEnd}>
          New messages <span aria-hidden="true">↓</span>
        </button>
      )}
    </div>
  );
}

const panes = () => [...document.querySelectorAll(".chat__main, .chat__thread")];
const inSight = (el: Element) => el.getClientRects().length > 0;

/** Marks what's on screen as read, until something is marked unread: then not before this opens again, or you write here. */
export function ReadUpTo({ channelId, newest, seen, news, mine = false }: { channelId: string; newest: string | undefined; seen: string[]; /** Changes with anything else the inbox may say about these. */ news: string; /** Whether you wrote `newest`. */ mine?: boolean | undefined }) {
  const router = useRouter();
  const key = `${channelId}:${newest ?? ""}:${seen.join()}:${news}`;
  const paused = useRef<string | null>(null);
  const latest = useRef({ newest, seen });
  latest.current = { newest, seen };
  useEffect(() => {
    if (mine && paused.current !== latest.current.newest) paused.current = null;
    const go = async () => {
      if (document.hidden || !panes().some(inSight) || paused.current !== null) return;
      if (await readChannel(channelId, latest.current.newest, latest.current.seen).catch(() => false)) router.refresh();
    };
    void go();
    const onVisible = () => void go();
    document.addEventListener("visibilitychange", onVisible);
    // On a narrow screen the list of conversations takes the place of the messages.
    let sight = panes().some(inSight);
    const watch = new ResizeObserver(() => {
      const was = sight;
      sight = panes().some(inSight);
      if (sight && !was) void go();
    });
    panes().forEach((p) => watch.observe(p));
    return () => {
      watch.disconnect();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [key, channelId, router, mine]);
  useEffect(() => {
    const marked = (e: Event) => (paused.current = (e as CustomEvent<string | null>).detail ? (latest.current.newest ?? "") : null);
    window.addEventListener(UNREAD, marked);
    return () => window.removeEventListener(UNREAD, marked);
  }, []);
  return null;
}

export function MarkUnread({ id }: { id: string }) {
  const [said, setSaid] = useState("");
  const say = (detail: string | null) => window.dispatchEvent(new CustomEvent(UNREAD, { detail }));
  const mark = async () => {
    // First, or the page would mark it read again as soon as it hears of the change.
    say(id);
    const error = (await reach(() => markUnread(id)))?.error;
    if (error) say(null);
    setSaid(error ?? "Unread until you next open this.");
  };
  return (
    <>
      <button type="button" className="linky" onClick={() => void mark()}>
        Mark unread
      </button>
      <span className="note" role="status">
        {said}
      </span>
    </>
  );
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
