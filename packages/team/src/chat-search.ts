/**
 * What someone means by a search in Chat: `from:ada in:#front-desk has:link lease`.
 * Anything that isn't one of these operators, or doesn't make sense as one, is searched for
 * as it stands. No server imports, so it can be tested without a database.
 */
import { PART, readDay } from "./mail-search";

export interface ChatSearch {
  /** Each has to be in the name of whoever wrote it. `me` is whoever is searching. */
  from: string[];
  /** Each has to be in the name of the channel, or of someone a direct message is with. */
  in: string[];
  /** Written before this day began. */
  before?: string | undefined;
  /** Written on this day or later. */
  after?: string | undefined;
  hasFile: boolean;
  hasLink: boolean;
  /** In a thread: a reply, or a message with replies. */
  isThread: boolean;
  /** What's left to look for: each word, or a few in quotes, has to be in the message. */
  words: string[];
}

export const CHAT_SEARCH_HELP: { example: string; means: string }[] = [
  { example: "from:ada", means: "written by someone called Ada. From:me finds your own" },
  { example: "in:front-desk", means: "in that channel, or in direct messages with someone of that name" },
  { example: "has:file", means: "with a file" },
  { example: "has:link", means: "with a web address" },
  { example: "is:thread", means: "in a thread" },
  { example: "after:2026-03-01", means: "written on that day or later. Today and yesterday work too" },
  { example: "before:2026-04-01", means: "written before that day" },
];

/** `today` is the day where the person is. */
export function parseChatSearch(raw: string, today: string): ChatSearch {
  const out: ChatSearch = { from: [], in: [], hasFile: false, hasLink: false, isThread: false, words: [] };
  const take = (name: string | undefined, value: string): boolean => {
    if (!value) return false;
    switch (name) {
      case "from": {
        const who = value.replace(/^@/, "");
        return !!who && !!out.from.push(who);
      }
      case "in": {
        const where = value.replace(/^[#@]/, "");
        return !!where && !!out.in.push(where);
      }
      case "has":
        if (/^(files?|attachments?)$/i.test(value)) return (out.hasFile = true);
        return /^links?$/i.test(value) && (out.hasLink = true);
      case "is":
        return /^threads?$/i.test(value) && (out.isThread = true);
      case "before":
      case "after": {
        const day = readDay(value, today);
        if (!day) return false;
        // Given twice, the narrower one counts.
        const had = out[name];
        out[name] = !had || (name === "before" ? day < had : day > had) ? day : had;
        return true;
      }
      default:
        return false;
    }
  };
  for (const m of raw.slice(0, 500).matchAll(PART)) {
    if (take(m[1]?.toLowerCase(), (m[2] ?? m[3] ?? "").trim())) continue;
    const word = (m[1] ? m[0] : m[0].replace(/^"([^"]*)"$/, "$1")).trim();
    if (word) out.words.push(word);
  }
  return out;
}

/** Whether there's anything to look for. */
export const isEmptySearch = (q: ChatSearch): boolean => !q.words.length && !q.from.length && !q.in.length && !q.before && !q.after && !q.hasFile && !q.hasLink && !q.isThread;
