"use client";

import { buildPaletteGroups, flattenGroups, searchUrl, type EntityHit, type PaletteItem, type SavedPrompt } from "@/lib/command-palette";
import { isHidden } from "@/lib/menu";
import {
  CREATE_KEYS,
  CREATE_LABELS,
  GO_KEYS,
  GO_LABELS,
  isTypingTarget,
  matchShortcut,
  pendingShortcutPrefix,
  setPendingShortcutPrefix,
  setShortcutsEnabled,
} from "@/lib/shortcuts";
import { openBeside, SPLIT_KEY } from "./split";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

const KEY_ROWS: readonly [string, string][] = [
  ["⌘K / Ctrl K", "Search and commands"],
  ["/", "The same"],
  ["?", "This list"],
  [SPLIT_KEY, "Split the window, or close the second half"],
  ["F6", "Move between the two halves"],
  ["j / k", "Next or previous row"],
  ["o", "Open the focused row"],
  ["⇧ O", "Open it beside this page"],
  ["e", "Done, archive or close"],
  ["r", "Reply"],
  ["f", "Forward"],
  ["s", "Flag mail, or remove the flag"],
  ["#", "Delete mail"],
  ["u", "Back to the list"],
  ["x", "Choose mail, or a form response"],
  ["a", "Assign a form response to me"],
];

/** Search across the workspace, jump to apps, start things, and run shortcuts. */
export function Commands({ canEdit, hidden }: { canEdit: boolean; hidden: string[] }) {
  const router = useRouter();
  const path = usePathname();
  const dialog = useRef<HTMLDialogElement>(null);
  const help = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const [q, setQ] = useState("");
  const [found, setFound] = useState<{ query: string; rows: EntityHit[] }>({ query: "", rows: [] });
  const [prompts, setPrompts] = useState<SavedPrompt[]>([]);
  const [active, setActive] = useState(0);
  const [keysOn, setKeysOn] = useState(true);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string>();

  useEffect(() => {
    const sync = () => {
      const on = localStorage.getItem("shortcuts") !== "off";
      setKeysOn(on);
      setShortcutsEnabled(on);
    };
    sync();
    window.addEventListener("storage", sync);
    // From the settings, in this same page.
    window.addEventListener("shortcuts-changed", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("shortcuts-changed", sync);
    };
  }, []);

  useEffect(() => {
    dialog.current?.close();
    help.current?.close();
    setPendingShortcutPrefix(null);
  }, [path]);

  const show = useCallback(() => {
    if (dialog.current?.open) return;
    setQ("");
    setFound({ query: "", rows: [] });
    setActive(0);
    setSearchError(undefined);
    setSearching(false);
    dialog.current?.showModal();
    // The palette works without them, so a failure isn't worth mentioning.
    fetch("/api/assistant/prompts", { headers: { Accept: "application/json" } })
      .then(async (r) => r.ok && setPrompts((await r.json()) as SavedPrompt[]))
      .catch(() => {});
    requestAnimationFrame(() => input.current?.focus());
  }, []);

  useEffect(() => {
    const term = q.trim();
    if (!term) {
      setFound({ query: "", rows: [] });
      setSearching(false);
      setSearchError(undefined);
      return;
    }
    const stop = new AbortController();
    const timer = window.setTimeout(() => {
      setSearching(true);
      setSearchError(undefined);
      fetch(searchUrl(term), { signal: stop.signal, headers: { Accept: "application/json" } })
        .then(async (response) => {
          if (!response.ok) throw new Error("search failed");
          const rows = (await response.json()) as unknown;
          if (stop.signal.aborted) return;
          setFound({ query: term, rows: Array.isArray(rows) ? (rows as EntityHit[]) : [] });
        })
        .then(() => {
          if (!stop.signal.aborted) setSearching(false);
        })
        .catch((error: unknown) => {
          if ((error as { name?: string }).name === "AbortError") return;
          setFound({ query: "", rows: [] });
          setSearching(false);
          setSearchError("Couldn't search just now. Try again.");
        });
    }, 120);
    return () => {
      window.clearTimeout(timer);
      stop.abort();
    };
  }, [q]);

  const groups = useMemo(
    () => buildPaletteGroups(q, found.query === q.trim() ? found.rows : [], canEdit, prompts, hidden),
    [q, found, canEdit, prompts, hidden],
  );
  const items = useMemo(() => flattenGroups(groups), [groups]);
  const at = items.length === 0 ? -1 : Math.min(Math.max(active, 0), items.length - 1);
  const activeItem = at >= 0 ? items[at] : undefined;

  const indexedGroups = useMemo(() => {
    let index = -1;
    return groups.map((group) => ({
      ...group,
      items: group.items.map((item) => ({ item, index: ++index })),
    }));
  }, [groups]);

  const run = (item: PaletteItem | undefined, beside = false) => {
    if (!item) return;
    dialog.current?.close();
    if (!beside || !openBeside(item.href)) router.push(item.href);
  };

  useEffect(() => {
    if (!dialog.current?.open) return;
    dialog.current.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [at, indexedGroups]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onKey = (e: KeyboardEvent) => {
      const typing = isTypingTarget(e.target as Element | null);
      const pending = pendingShortcutPrefix();
      const hadPrefix = pending !== null;
      const modalOpen = Boolean(document.querySelector("dialog[open]"));
      const result = matchShortcut({
        key: e.key,
        metaKey: e.metaKey,
        ctrlKey: e.ctrlKey,
        altKey: e.altKey,
        shiftKey: e.shiftKey,
        defaultPrevented: e.defaultPrevented,
        typing,
        keysOn,
        prefix: pending,
      });

      if (result.type === "open-palette") {
        if (modalOpen && !dialog.current?.open) return;
        e.preventDefault();
        setPendingShortcutPrefix(null);
        clearTimeout(timer);
        show();
        return;
      }
      if (result.type === "open-help") {
        if (modalOpen && !help.current?.open) return;
        e.preventDefault();
        setPendingShortcutPrefix(null);
        clearTimeout(timer);
        if (help.current?.open) help.current.close();
        else help.current?.showModal();
        return;
      }
      if (result.type === "leader") {
        if (modalOpen) return;
        e.preventDefault();
        setPendingShortcutPrefix(result.prefix);
        clearTimeout(timer);
        timer = setTimeout(() => {
          setPendingShortcutPrefix(null);
        }, 1500);
        return;
      }
      if (result.type === "navigate") {
        if (modalOpen) return;
        e.preventDefault();
        setPendingShortcutPrefix(null);
        clearTimeout(timer);
        if (!isHidden(result.href, hidden)) router.push(result.href);
        return;
      }

      if (hadPrefix) {
        setPendingShortcutPrefix(null);
        clearTimeout(timer);
        return;
      }
      if (modalOpen || typing || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || !keysOn) return;

      if (!/^[a-z#]$/i.test(e.key)) return;
      const key = e.key.toLowerCase();
      const rows = [...document.querySelectorAll<HTMLElement>("main [data-row]")].filter((row) => row.checkVisibility());
      const linkIn = (row: HTMLElement) => (row.matches("a") ? row : row.querySelector<HTMLElement>("a[href]"));
      const here = rows.findIndex((row) => row.contains(document.activeElement));

      if (key === "j" || key === "k") {
        const next = rows[here < 0 ? 0 : Math.min(rows.length - 1, Math.max(0, here + (key === "j" ? 1 : -1)))];
        if (!next) return;
        e.preventDefault();
        linkIn(next)?.focus();
        next.scrollIntoView({ block: "nearest" });
        return;
      }
      if (key === "o" && here >= 0) {
        e.preventDefault();
        const link = linkIn(rows[here]!);
        if (!(e.shiftKey && link?.getAttribute("href") && openBeside(link.getAttribute("href")!))) link?.click();
        return;
      }

      const button =
        (here >= 0 && rows[here]!.querySelector<HTMLElement>(`[data-hotkey="${key}"]`)) ||
        [...document.querySelectorAll<HTMLElement>(`main [data-hotkey="${key}"]`)].find((el) => !el.closest("[data-row]"));
      if (!button) return;
      e.preventDefault();
      const neighbour = here >= 0 ? (rows[here + 1] ?? rows[here - 1]) : undefined;
      button.click();
      if (neighbour && (key === "e" || key === "#")) linkIn(neighbour)?.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      clearTimeout(timer);
      setPendingShortcutPrefix(null);
    };
  }, [hidden, keysOn, router, show]);

  const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-");
  const move = (direction: 1 | -1) => {
    if (!items.length) return;
    const current = at < 0 ? (direction === 1 ? -1 : items.length) : at;
    setActive((current + direction + items.length) % items.length);
  };

  return (
    <>
      <button type="button" className="side__search" onClick={show}>
        Search or go to… <kbd>⌘K</kbd>
      </button>

      <dialog ref={dialog} className="cmdk" aria-label="Search and commands" onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        <div className="cmdk__search">
          <input
            ref={input}
            type="search"
            role="combobox"
            aria-expanded="true"
            aria-controls="palette-list"
            aria-activedescendant={at >= 0 ? `cmdk-${at}` : undefined}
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
                move(e.key === "ArrowDown" ? 1 : -1);
              } else if (e.key === "Enter") {
                e.preventDefault();
                run(activeItem, e.shiftKey);
              } else if (e.key === "Escape") {
                e.preventDefault();
                dialog.current?.close();
              }
            }}
          />
          {(searching || searchError) && (
            <span className={searchError ? "cmdk__status cmdk__status--error" : "cmdk__status"} role="status">
              {searchError ?? "Searching…"}
            </span>
          )}
        </div>

        <div role="listbox" id="palette-list" aria-label="Results" className="cmdk__list">
          {indexedGroups.length === 0 ? (
            <p className="cmdk__empty">{searching ? "Searching…" : "Type to search, or choose a command."}</p>
          ) : (
            indexedGroups.map((group) => (
              <div key={group.label} role="group" aria-labelledby={`cmdk-group-${slug(group.label)}`} className="cmdk__group">
                <div id={`cmdk-group-${slug(group.label)}`} role="presentation" className="cmdk__group-title">
                  {group.label}
                </div>
                {group.items.map(({ item, index }) => (
                  <div
                    key={item.key}
                    id={`cmdk-${index}`}
                    role="option"
                    aria-selected={index === at}
                    className="cmdk__item"
                    onClick={(e) => run(item, e.shiftKey)}
                    onMouseMove={() => index !== at && setActive(index)}
                  >
                    <span className="cmdk__kind">{item.kind}</span>
                    <span className={item.done ? "cmdk__title is-done" : "cmdk__title"}>{item.title}</span>
                    {item.detail && <span className="cmdk__detail">{item.detail}</span>}
                    {item.shortcut && <kbd className="cmdk__shortcut">{item.shortcut}</kbd>}
                  </div>
                ))}
              </div>
            ))
          )}
        </div>

        <div className="cmdk__hint" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> move
          </span>
          <span>
            <kbd>↵</kbd> open
          </span>
          <span>
            <kbd>⇧ ↵</kbd> open beside
          </span>
          <span>
            <kbd>esc</kbd> close
          </span>
        </div>
      </dialog>

      <button type="button" className="side__help" onClick={() => help.current?.showModal()}>
        Keyboard shortcuts
      </button>

      <dialog ref={help} className="cmdk-help" aria-labelledby="help-title" onClick={(e) => e.target === e.currentTarget && e.currentTarget.close()}>
        <h2 id="help-title">Keyboard shortcuts</h2>
        <div className="cmdk-help__cols">
          <dl>
            {KEY_ROWS.map(([keys, what]) => (
              <div key={keys}>
                <dt>
                  <kbd>{keys}</kbd>
                </dt>
                <dd>{what}</dd>
              </div>
            ))}
          </dl>
          <dl>
            {Object.entries(GO_KEYS).filter(([, href]) => !isHidden(href, hidden)).map(([key, href]) => (
              <div key={`go-${key}`}>
                <dt>
                  <kbd>g {key}</kbd>
                </dt>
                <dd>{GO_KEYS[key] ? GO_LABELS[key] ?? href : href}</dd>
              </div>
            ))}
            {Object.entries(CREATE_KEYS).filter(([, href]) => !isHidden(href, hidden)).map(([key, href]) => (
              <div key={`create-${key}`}>
                <dt>
                  <kbd>c {key}</kbd>
                </dt>
                <dd>{CREATE_KEYS[key] ? CREATE_LABELS[key] ?? href : href}</dd>
              </div>
            ))}
          </dl>
        </div>
        <label className="cmdk-help__check">
          <input
            type="checkbox"
            checked={keysOn}
            onChange={(e) => {
              const on = e.target.checked;
              setKeysOn(on);
              setShortcutsEnabled(on);
              localStorage.setItem("shortcuts", on ? "on" : "off");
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
