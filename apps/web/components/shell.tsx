"use client";

import { kindLabel, type EntityRef, type LiveEvent, type LiveTopic } from "@platform/team/model";
import Link from "./link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { searchAll } from "./mention-input";
import { paneParent } from "./split";

export interface NavEntry {
  label: string;
  href: string;
  count?: number;
}

export function Nav({ items, labelledBy }: { items: NavEntry[]; labelledBy?: string }) {
  const path = usePathname();
  // The longest match wins, so /docket/responses doesn't also mark /docket.
  const current = items.filter((i) => path === i.href || path.startsWith(`${i.href}/`)).sort((a, b) => b.href.length - a.href.length)[0]?.href;
  return (
    <ul aria-labelledby={labelledBy}>
      {items.map((i) => (
        <li key={i.href}>
          <Link href={i.href} aria-current={i.href === current ? "page" : undefined}>
            <span className="side__label">{i.label}</span>
            {i.count ? (
              <span className="side__n">
                {i.count > 99 ? "99+" : i.count}
                <span className="sr-only"> unread</span>
              </span>
            ) : null}
          </Link>
        </li>
      ))}
    </ul>
  );
}

export type LiveDetail = LiveEvent & { data?: string };
/** Everything but these topics only matters on its own pages; these also change the sidebar. */
const EVERYWHERE: LiveTopic[] = ["inbox", "chat", "mail", "favourites"];
const PAGES: Record<string, string[]> = { tasks: ["/today", "/tasks", "/calendar", "/chat", "/mail"], notes: ["/notes", "/trash"], canvas: ["/canvas", "/trash"], events: ["/today", "/calendar"], contacts: ["/contacts", "/mail"], files: ["/files", "/trash"], databases: ["/databases", "/trash"], rows: ["/databases"], assistant: ["/assistant"], pulls: ["/tasks"] };

/** Keeps the page current. One connection, dropped while the tab is hidden. */
export function Live() {
  const router = useRouter();
  const path = useRef("");
  path.current = usePathname();

  useEffect(() => {
    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (!document.cookie.split("; ").includes(`tz=${encodeURIComponent(zone)}`)) {
      document.cookie = `tz=${encodeURIComponent(zone)}; path=/; max-age=31536000; samesite=lax`;
      router.refresh();
    }
    let source: EventSource | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let missed = false;
    // The second view of a split window hears of changes through the first, so there's still one connection.
    const above = paneParent();
    let up = true;
    const refresh = (ms: number) => {
      timer ??= setTimeout(() => {
        timer = undefined;
        // A refresh that can't reach the server turns into a full page load, which would lose
        // whatever is being typed. Leave it until the connection is back.
        if (navigator.onLine && (above ? up : source?.readyState === EventSource.OPEN)) router.refresh();
        else missed = true;
      }, ms);
    };
    const heard = (e: LiveDetail) => {
      window.dispatchEvent(new CustomEvent("team-live", { detail: e }));
      if (e.data !== undefined) return;
      if (EVERYWHERE.includes(e.topic) || PAGES[e.topic]?.some((p) => path.current.startsWith(p))) refresh(["notes", "canvas", "rows"].includes(e.topic) ? 3000 : 250);
    };
    const connected = () => {
      // Anything could have changed while disconnected.
      if (missed) refresh(0);
      missed = false;
      window.dispatchEvent(new Event("team-live-open"));
    };
    if (above) {
      const onLive = (e: Event) => heard((e as CustomEvent<LiveDetail>).detail);
      const onOpen = () => {
        up = true;
        connected();
      };
      const onLost = () => {
        up = false;
        missed = true;
      };
      above.addEventListener("team-live", onLive);
      above.addEventListener("team-live-open", onOpen);
      above.addEventListener("team-live-lost", onLost);
      window.dispatchEvent(new Event("team-live-open"));
      return () => {
        above.removeEventListener("team-live", onLive);
        above.removeEventListener("team-live-open", onOpen);
        above.removeEventListener("team-live-lost", onLost);
        clearTimeout(timer);
      };
    }
    const open = () => {
      source ??= new EventSource("/api/live");
      source.onopen = connected;
      source.onerror = () => {
        missed = true;
        window.dispatchEvent(new Event("team-live-lost"));
        // The browser reconnects by itself, except after a refusal.
        if (source?.readyState === EventSource.CLOSED) {
          source = null;
          setTimeout(() => !document.hidden && open(), 5000);
        }
      };
      source.onmessage = (m) => heard(JSON.parse(m.data as string) as LiveDetail);
    };
    const onVisible = () => {
      if (document.hidden) {
        source?.close();
        source = null;
        missed = true;
      } else open();
    };
    if (!document.hidden) open();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      clearTimeout(timer);
      source?.close();
    };
  }, [router]);
  return null;
}

const GO: Record<string, [string, string]> = { i: ["/inbox", "Inbox"], m: ["/mail", "Mail"], t: ["/tasks", "Tasks"], n: ["/notes", "Notes"], f: ["/files", "Files"], c: ["/chat", "Chat"], a: ["/calendar", "Calendar"], p: ["/contacts", "Contacts"], b: ["/databases", "Databases"], d: ["/docket/responses", "Responses"] };
const CREATE: Record<string, [string, string]> = { t: ["/tasks/new", "New task"], n: ["/notes?new=1", "New note"], m: ["/mail/new", "New mail"], e: ["/calendar/new", "New event"], p: ["/contacts?new=1", "New contact"] };
const LIST: [string, string][] = [["j", "Next row"], ["k", "Previous row"], ["o", "Open"], ["e", "Done, or archive"], ["r", "Reply"], ["f", "Forward"], ["u", "Back to the list"]];
const CALENDAR: [string, string][] = [["d", "Day"], ["y", "3 days"], ["w", "Week"], ["m", "Month"], ["a", "Agenda"], ["t", "Today"], ["p", "Earlier"], ["n", "Later"]];

type Item = { key: string; title: string; detail?: string | undefined; kind: string; href: string; done?: boolean | undefined };

/** Search, commands and single-key shortcuts. */
export function Commands() {
  const router = useRouter();
  const path = usePathname();
  const dialog = useRef<HTMLDialogElement>(null);
  const help = useRef<HTMLDialogElement>(null);
  const [q, setQ] = useState("");
  const [found, setFound] = useState<EntityRef[]>([]);
  const [active, setActive] = useState(0);
  const [keysOn, setKeysOn] = useState(true);

  useEffect(() => {
    try {
      setKeysOn(localStorage.getItem("shortcuts") !== "off");
    } catch {
      // Not allowed in this window. Then they're on.
    }
  }, []);
  useEffect(() => {
    dialog.current?.close();
    help.current?.close();
  }, [path]);

  const show = useCallback(() => {
    if (dialog.current?.open) return;
    setQ("");
    setFound([]);
    setActive(0);
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    if (!q.trim()) return setFound([]);
    const stop = new AbortController();
    const t = setTimeout(() => {
      searchAll(q, stop.signal).then(setFound, () => {});
    }, 120);
    return () => {
      clearTimeout(t);
      stop.abort();
    };
  }, [q]);

  useEffect(() => {
    let prefix: string | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const rows = () => [...document.querySelectorAll<HTMLElement>("main [data-row]")].filter((row) => row.checkVisibility());
    const linkIn = (row: HTMLElement) => (row.matches("a") ? row : row.querySelector<HTMLElement>("a[href]"));
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "k") {
        e.preventDefault();
        return show();
      }
      const at = e.target as HTMLElement;
      if (!keysOn || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || document.querySelector("dialog[open]") || at.closest("input, textarea, select, [contenteditable=true], .bd")) return;
      const key = e.key;
      if (prefix) {
        const to = (prefix === "g" ? GO : CREATE)[key]?.[0];
        prefix = null;
        if (to) {
          e.preventDefault();
          router.push(to);
        }
        return;
      }
      if (key === "/") {
        e.preventDefault();
        return show();
      }
      if (key === "?") return help.current?.showModal();
      if (key === "g" || key === "c") {
        prefix = key;
        clearTimeout(timer);
        timer = setTimeout(() => (prefix = null), 1500);
        return;
      }
      const all = rows();
      const here = all.findIndex((r) => r.contains(document.activeElement));
      if (key === "j" || key === "k") {
        const next = all[here < 0 ? 0 : Math.min(all.length - 1, Math.max(0, here + (key === "j" ? 1 : -1)))];
        if (next) {
          e.preventDefault();
          linkIn(next)?.focus();
          next.scrollIntoView({ block: "nearest" });
        }
        return;
      }
      if (key === "o" && here >= 0) return linkIn(all[here]!)?.click();
      if (/^[a-z]$/.test(key)) {
        const button = (here >= 0 && all[here]!.querySelector<HTMLElement>(`[data-hotkey="${key}"]`)) || [...document.querySelectorAll<HTMLElement>(`main [data-hotkey="${key}"]`)].find((b) => !b.closest("[data-row]"));
        if (!button) return;
        e.preventDefault();
        // The row is about to go: move to its neighbour so the next key lands somewhere sensible.
        const neighbour = here >= 0 ? (all[here + 1] ?? all[here - 1]) : undefined;
        button.click();
        if (neighbour && key === "e") linkIn(neighbour)?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      clearTimeout(timer);
    };
  }, [keysOn, router, show]);

  const words = q.trim().toLowerCase();
  const commands: Item[] = [
    ...Object.values(CREATE).map(([href, title]) => ({ key: href, title, kind: "create", href: q.trim() && href === "/tasks/new" ? `${href}?title=${encodeURIComponent(q.trim())}` : href })),
    ...Object.values(GO).map(([href, title]) => ({ key: href, title, kind: "go to", href })),
  ].filter((c) => !words || c.title.toLowerCase().includes(words));
  const items: Item[] = [
    ...(words ? found.map((f) => ({ key: `${f.kind}:${f.id}`, title: f.title, detail: f.detail, kind: kindLabel(f.kind), href: f.href, done: f.done })) : []),
    ...commands,
    ...(words && !commands.some((c) => c.key === "/tasks/new") ? [{ key: "make-task", title: `New task “${q.trim()}”`, kind: "create", href: `/tasks/new?title=${encodeURIComponent(q.trim())}` }] : []),
  ];
  const at = Math.min(active, items.length - 1);
  const run = (i: Item) => {
    dialog.current?.close();
    router.push(i.href);
  };
  useEffect(() => {
    dialog.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at]);

  return (
    <>
      <button type="button" className="side__search" onClick={show}>
        Search or go to… <kbd>⌘K</kbd>
      </button>
      <dialog ref={dialog} className="palette" aria-label="Search and commands" onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        <input
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={items.length ? `palette-${at}` : undefined}
          aria-label="Search everything"
          placeholder="Search tasks, notes, mail, messages, people…"
          value={q}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              if (items.length) setActive((at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length);
            } else if (e.key === "Enter" && items[at]) {
              e.preventDefault();
              run(items[at]);
            }
          }}
        />
        <ul role="listbox" id="palette-list" aria-label="Results">
          {items.map((i, n) => (
            <li key={i.key} id={`palette-${n}`} role="option" aria-selected={n === at} onClick={() => run(i)} onMouseMove={() => n !== at && setActive(n)}>
              <span className="kind">{i.kind}</span>
              <span className={i.done ? "menu__title is-done" : "menu__title"}>{i.title}</span>
              <span className="menu__detail">{i.detail}</span>
            </li>
          ))}
        </ul>
      </dialog>
      <button type="button" className="side__help" onClick={() => help.current?.showModal()}>
        Keyboard shortcuts
      </button>
      <dialog ref={help} className="help" aria-labelledby="help-title" onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        <h2 id="help-title">Keyboard shortcuts</h2>
        <div className="help__cols">
          <dl>
            {[["⌘K", "Search and commands"], ["/", "The same"], ["?", "This list"], ...LIST].map(([k, what]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          <dl>
            {[...Object.entries(GO).map(([k, v]) => [`g ${k}`, v[1]]), ...Object.entries(CREATE).map(([k, v]) => [`c ${k}`, v[1]])].map(([k, what]) => (
              <div key={k}>
                <dt>
                  <kbd>{k}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          {path === "/calendar" && (
            <dl aria-label="In the calendar">
              {CALENDAR.map(([k, what]) => (
                <div key={k}>
                  <dt>
                    <kbd>{k}</kbd>
                  </dt>
                  <dd>{what}</dd>
                </div>
              ))}
            </dl>
          )}
        </div>
        <label className="check">
          <input
            type="checkbox"
            checked={keysOn}
            onChange={(e) => {
              setKeysOn(e.target.checked);
              localStorage.setItem("shortcuts", e.target.checked ? "on" : "off");
            }}
          />
          Single-key shortcuts on this device
        </label>
        <form method="dialog">
          <button>Close</button>
        </form>
      </dialog>
    </>
  );
}

/** Tells the server this person has opened something, once it's on screen. */
export function Seen({ action, on }: { action: () => Promise<unknown>; on: string }) {
  const run = useRef(action);
  run.current = action;
  useEffect(() => {
    const go = () => {
      if (!document.hidden) run.current().catch(() => {});
    };
    go();
    document.addEventListener("visibilitychange", go);
    return () => document.removeEventListener("visibilitychange", go);
  }, [on]);
  return null;
}
