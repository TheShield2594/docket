/** The emoji people choose from, and which of them this person uses. The list is big, so it's only loaded once someone opens it. */
import { REACTIONS } from "@platform/team/model";

export interface Emoji {
  emoji: string;
  name: string;
  /** What it's found by, in lower case. */
  words: string;
}
export interface EmojiGroup {
  name: string;
  emoji: Emoji[];
}

/** Newer ones show as an empty box on many devices. */
const NEWEST = 15.1;

let loading: Promise<EmojiGroup[]> | undefined;
export const loadEmoji = (): Promise<EmojiGroup[]> =>
  (loading ??= Promise.all([import("unicode-emoji-json/data-by-group.json"), import("emojilib")]).then(
    ([groups, words]) => {
      const known = words.default as Record<string, string[]>;
      return groups.default.map((g) => ({
        name: g.name,
        emoji: g.emojis.filter((e) => Number(e.emoji_version) <= NEWEST).map((e) => ({ emoji: e.emoji, name: e.name, words: [e.name, ...(known[e.emoji] ?? [])].join(" ").replaceAll("_", " ").toLowerCase() })),
      }));
    },
    (e: unknown) => {
      // So that opening it again tries again.
      loading = undefined;
      throw e;
    },
  ));

/** Those that fit every word, with names that start with what was typed first. */
export function findEmoji(groups: EmojiGroup[], q: string): Emoji[] {
  const typed = q.trim().toLowerCase().replace(/^:|:$/g, "").replaceAll("_", " ");
  const words = typed.split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const rank = (e: Emoji) => (e.name.toLowerCase().startsWith(typed) ? 0 : e.words.split(" ").includes(typed) ? 1 : 2);
  return groups
    .flatMap((g) => g.emoji)
    .filter((e) => words.every((w) => e.words.includes(w)))
    .map((e, i) => ({ e, i, r: rank(e) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.e);
}

const KEY = "emoji-recent";
const KEPT = 16;
/** How many are beside a message, to use with one click. */
export const QUICK = 3;
export const FIRST: readonly string[] = REACTIONS;

/** What was used last comes first, filled up with the usual ones. */
export const withRecent = (recent: readonly string[], n: number): string[] => [...new Set([...recent, ...FIRST])].slice(0, n);

let recent: readonly string[] | undefined;
const listeners = new Set<() => void>();
const NONE: readonly string[] = [];
export function recentEmoji(): readonly string[] {
  if (recent) return recent;
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    recent = Array.isArray(kept) ? kept.filter((x): x is string => typeof x === "string").slice(0, KEPT) : NONE;
  } catch {
    recent = NONE;
  }
  return recent;
}
export const noRecent = (): readonly string[] => NONE;
export function rememberEmoji(emoji: string): void {
  // Those beside a message stay where they are, so that a second click takes the same one back.
  if (withRecent(recentEmoji(), QUICK).includes(emoji)) return;
  recent = [emoji, ...recentEmoji().filter((e) => e !== emoji)].slice(0, KEPT);
  try {
    localStorage.setItem(KEY, JSON.stringify(recent));
  } catch {
    // Private windows can refuse. It's remembered until the page goes.
  }
  for (const l of listeners) l();
}
export function onRecent(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}
