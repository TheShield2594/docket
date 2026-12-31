/**
 * Messages someone started and hasn't sent, kept in this browser so that going
 * somewhere else and coming back doesn't lose them. Kept by person, as a
 * computer can be shared, and forgotten once sent or after a month.
 */
const PREFIX = "draft:";
const KEEP_MS = 30 * 86_400_000;

export const draftKey = (user: string, channelId: string, threadId?: string): string => `${PREFIX}${user}:${channelId}${threadId ? `:${threadId}` : ""}`;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;
const read = (raw: string | null): { text: string; at: number } | null => {
  try {
    const d = JSON.parse(raw ?? "null") as { text?: unknown; at?: unknown } | null;
    return typeof d?.text === "string" && typeof d.at === "number" ? { text: d.text, at: d.at } : null;
  } catch {
    return null;
  }
};

/** What was being written here, or nothing. Also clears away old ones. */
export function loadDraft(key: string, given?: Store, now = Date.now()): string {
  try {
    // Asking for it fails too where browsers are told to keep nothing.
    const store = given ?? localStorage;
    const keys = Array.from({ length: store.length }, (_, i) => store.key(i)).filter((k): k is string => !!k?.startsWith(PREFIX));
    for (const k of keys) if (!(now - (read(store.getItem(k))?.at ?? 0) < KEEP_MS)) store.removeItem(k);
    return read(store.getItem(key))?.text ?? "";
  } catch {
    return "";
  }
}
export function keepDraft(key: string, text: string, given?: Store, now = Date.now()): void {
  try {
    const store = given ?? localStorage;
    if (text.trim()) store.setItem(key, JSON.stringify({ text, at: now }));
    else store.removeItem(key);
  } catch {
    // Full, or not allowed in this window. Then it's kept for as long as the page is.
  }
}
