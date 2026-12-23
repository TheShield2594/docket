"use client";

import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { isTypingTarget, shortcutsEnabled } from "@/lib/shortcuts";

/**
 * Two views in one window. The second is a frame holding another page of this
 * site, so every app works in it as it does on its own. The two talk through
 * events on the outer window.
 */
export const SPLIT_KEY = "\\";
const WIDE = "(min-width: 1200px)";
const KEPT = "split";

/** Runs before anything is drawn, so a framed page never flashes its sidebar. */
export const PANE_SCRIPT = `if(self!==top)document.documentElement.dataset.pane=""`;

/** The outer window, from inside the second view. */
export const paneParent = (): Window | null => (typeof window !== "undefined" && window.parent !== window && document.documentElement.dataset.pane !== undefined ? window.parent : null);

const tell = (to: Window, name: string, detail?: string) => to.dispatchEvent(new CustomEvent(name, { detail }));
const told = (e: Event) => (e as CustomEvent<string>).detail;

/** Opens a page in the other view: the second from the first, and the first from the second. False if there's no room for two. */
export function openBeside(href: string): boolean {
  // A call is a page of its own: nothing may frame it.
  if (href.startsWith("/call/")) return false;
  const above = paneParent();
  if (!above && !window.matchMedia(WIDE).matches) return false;
  tell(above ?? window, above ? "split-main" : "split-open", href);
  return true;
}

export function Split() {
  const router = useRouter();
  const path = usePathname();
  const frame = useRef<HTMLIFrameElement>(null);
  const [src, setSrc] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const isOpen = useRef(false);
  isOpen.current = src !== null;

  useEffect(() => {
    // Again, for when an error page has replaced the whole document since.
    if (window.parent !== window) document.documentElement.dataset.pane = "";
    const above = paneParent();
    if (!above) return;
    // The title is set just after the page is.
    const t = setTimeout(() => tell(above, "split-at", `${location.pathname}${location.search}\n${document.title}`), 100);
    return () => clearTimeout(t);
  }, [path]);

  useEffect(() => {
    const above = paneParent();
    const focusMain = () => document.getElementById("main")?.focus();
    const close = () => {
      setSrc(null);
      sessionStorage.removeItem(KEPT);
      focusMain();
    };
    const open = (href: string) => {
      sessionStorage.setItem(KEPT, href);
      // Going somewhere in a frame that's open keeps what its page has loaded.
      if (isOpen.current && frame.current?.contentWindow) {
        tell(frame.current.contentWindow, "split-go", href);
        frame.current.contentWindow.focus();
      } else setSrc(href);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === "F6" && (above || isOpen.current)) {
        e.preventDefault();
        if (above) tell(above, "split-focus");
        else frame.current?.contentWindow?.focus();
      }
      if (e.key !== SPLIT_KEY || !shortcutsEnabled() || isTypingTarget(e.target as Element) || document.querySelector("dialog[open]")) return;
      e.preventDefault();
      if (above) tell(above, "split-close");
      else if (isOpen.current) close();
      else openBeside(`${location.pathname}${location.search}`);
    };
    const onGo = (e: Event) => router.push(told(e));
    const onOpen = (e: Event) => open(told(e));
    const onAt = (e: Event) => {
      const [href = "", name = ""] = told(e).split("\n");
      sessionStorage.setItem(KEPT, href);
      setTitle(name.replace(/ · Platform$/, ""));
    };
    const onMain = (e: Event) => {
      router.push(told(e));
      window.focus();
      focusMain();
    };
    const onFocus = () => {
      window.focus();
      focusMain();
    };
    document.addEventListener("keydown", onKey);
    const here: [string, (e: Event) => void][] = above ? [["split-go", onGo]] : [["split-open", onOpen], ["split-close", close], ["split-at", onAt], ["split-main", onMain], ["split-focus", onFocus]];
    for (const [name, run] of here) window.addEventListener(name, run);
    if (!above) setSrc(sessionStorage.getItem(KEPT));
    return () => {
      document.removeEventListener("keydown", onKey);
      for (const [name, run] of here) window.removeEventListener(name, run);
    };
  }, [router]);

  if (src === null) return null;
  return (
    <section className="pane" aria-label="Second view">
      <div className="pane__bar">
        <span>{title}</span>
        <button type="button" className="quiet" onClick={() => tell(window, "split-close")} aria-label="Close the second view">
          Close
        </button>
      </div>
      <iframe ref={frame} src={src} title="Second view" onLoad={() => document.activeElement === document.body && frame.current?.contentWindow?.focus()} />
    </section>
  );
}

export function SplitButton() {
  return (
    <button type="button" className="side__split" onClick={() => openBeside(`${location.pathname}${location.search}`)}>
      Split the window
    </button>
  );
}
