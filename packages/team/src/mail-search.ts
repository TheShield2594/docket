/**
 * What someone means by a search in Mail: `from:ada has:attachment before:2026-03-01 lease`.
 * Anything that isn't one of these operators, or doesn't make sense as one, is searched for
 * as it stands. No server imports, so it can be tested without a database.
 */
import { addDays } from "./time";

export interface MailSearch {
  /** Each has to be in the sender's name or address. */
  from: string[];
  /** Each has to be in the name or address of someone it's to, or copied to. */
  to: string[];
  subject: string[];
  hasAttachment: boolean;
  /** Sent before this day began. */
  before?: string | undefined;
  /** Sent on this day or later. */
  after?: string | undefined;
  unread?: boolean | undefined;
  /** What's left to look for in the words of the mail. */
  text: string;
}

export const SEARCH_HELP: { example: string; means: string }[] = [
  { example: "from:ada", means: "from someone called Ada, or from an address with that in it" },
  { example: "to:office@example.org", means: "to that address, or copied to it" },
  { example: 'subject:"spring term"', means: "with those words in the subject" },
  { example: "has:attachment", means: "with a file" },
  { example: "after:2026-03-01", means: "sent on that day or later. Today and yesterday work too" },
  { example: "before:2026-04-01", means: "sent before that day" },
  { example: "is:unread", means: "not read yet. Is:read finds the rest" },
];

/** A day as people type it, or null when there's no such day. */
export function readDay(value: string, today: string): string | null {
  const word = value.toLowerCase();
  if (word === "today") return today;
  if (word === "yesterday") return addDays(today, -1);
  const m = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/.exec(value);
  if (!m) return null;
  const day = `${m[1]}-${m[2]!.padStart(2, "0")}-${m[3]!.padStart(2, "0")}`;
  const d = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === day ? day : null;
}

/** One word, an operator with its value, or something in quotation marks. */
export const PART = /(?:([a-z]+):)?(?:"([^"]*)"|(\S+))/giu;

/** `today` is the day where the person is. */
export function parseMailSearch(raw: string, today: string): MailSearch {
  const out: MailSearch = { from: [], to: [], subject: [], hasAttachment: false, text: "" };
  const input = raw.slice(0, 500);
  const words: string[] = [];
  let cut = false;
  for (const m of input.matchAll(PART)) {
    const value = (m[2] ?? m[3] ?? "").trim();
    const taken = ((): boolean => {
      if (!value) return false;
      switch (m[1]?.toLowerCase()) {
        case "from":
          return !!out.from.push(value);
        case "to":
          return !!out.to.push(value);
        case "subject":
          return !!out.subject.push(value);
        case "has":
          return /^(attachments?|files?)$/i.test(value) && (out.hasAttachment = true);
        case "is":
          if (!/^(un)?read$/i.test(value)) return false;
          out.unread = value.toLowerCase() === "unread";
          return true;
        case "before":
        case "after": {
          const which = m[1]!.toLowerCase() as "before" | "after";
          const day = readDay(value, today);
          if (!day) return false;
          // Given twice, the narrower one counts.
          const had = out[which];
          out[which] = !had ? day : which === "before" ? (day < had ? day : had) : day > had ? day : had;
          return true;
        }
        default:
          return false;
      }
    })();
    if (taken) cut = true;
    else words.push(m[0]);
  }
  // Without operators it's exactly what was typed, as it always was.
  out.text = cut ? words.map((w) => w.replace(/^"([^"]*)"$/, "$1")).join(" ").trim() : raw.trim();
  return out;
}
