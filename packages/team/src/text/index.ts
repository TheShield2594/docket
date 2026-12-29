/**
 * The text format used everywhere people write: a small, safe subset of
 * Markdown plus mentions. Mentions are stored as `@[Label](kind:id)`, so a
 * link keeps working when the thing it points at is renamed.
 *
 * `parse` returns plain data, never HTML, so nothing anyone types can become markup.
 */

import { kindLabel } from "../model";
export { excerptAroundMention, extractOutline, type OutlineHeading } from "../note-outline";

export interface Mention {
  label: string;
  kind: string;
  id: string;
}

const MENTION = /@\[([^\]\n]{1,200})\]\(([a-z]{2,16}):([A-Za-z0-9_]{1,64})\)/;

export function mentionToken(m: Mention): string {
  const label = m.label.replace(/[[\]\n]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || "Untitled";
  return `@[${label}](${m.kind}:${m.id})`;
}

/**
 * A database shown inside a note: a line of its own, as `!@[Label](database:id)`,
 * with `{…}` after it for one of its views or some filters, written as they are
 * in the address of the database's page. It mentions the database like any other text.
 */
export interface Embed {
  label: string;
  id: string;
  /** Address parameters: `view=…`, or `layout=…&f=…`. */
  query: string;
}
const EMBED = /^[ \t]*!(@\[([^\]\n]{1,200})\]\(database:([A-Za-z0-9_]{1,64})\))(?:\{([^{}\n]{0,2000})\})?[ \t]*$/;

export const embedToken = (e: Embed): string => `!${mentionToken({ label: e.label, kind: "database", id: e.id })}${e.query ? `{${e.query.replace(/[{}\n]/g, "")}}` : ""}`;

export function readEmbed(line: string): Embed | null {
  const m = EMBED.exec(line);
  return m && { label: m[2]!, id: m[3]!, query: m[4] ?? "" };
}
/** The same text with a plain link where a database is shown. */
export const unembed = (text: string): string => text.replace(new RegExp(EMBED, "gm"), "$1");

/** Every distinct thing a text mentions, in order. */
export function findMentions(text: string): Mention[] {
  const seen = new Map<string, Mention>();
  for (const m of text.matchAll(new RegExp(MENTION, "g"))) {
    const key = `${m[2]}:${m[3]}`;
    if (!seen.has(key)) seen.set(key, { label: m[1]!, kind: m[2]!, id: m[3]! });
  }
  return [...seen.values()];
}

/** Where to cut a text, so as not to split a character that takes two places, such as an emoji. */
const cut = (text: string, end: number): number => (/[\uD800-\uDBFF]/.test(text.charAt(end - 1)) ? end - 1 : end);

/** The start of a text, never ending inside a mention. */
export function shorten(text: string, max: number): string {
  if (text.length <= max) return text;
  let end = max - 1;
  for (const m of text.matchAll(new RegExp(MENTION, "g"))) if (m.index < end && m.index + m[0].length > end) end = m.index;
  return `${text.slice(0, cut(text, end)).trimEnd()}…`;
}

/** The text with people named instead of mentioned, for repeating what someone said without calling anyone again. */
export const unmention = (text: string): string => text.replace(new RegExp(MENTION, "g"), (all, label: string, kind: string) => (kind === "user" ? label : all));

/** The text as one plain line, for previews and notifications. */
export function plainText(text: string, max = 160): string {
  let inQuote = false;
  const lines = unembed(text)
    .split(/\r?\n/)
    .map((line) => {
      const quote = /^(\s*)>\s?(.*)$/.exec(line);
      if (!quote) {
        inQuote = false;
        return line;
      }
      let rest = quote[2]!;
      // Only the first line of a blockquote with a real callout marker loses it.
      if (!inQuote) rest = rest.replace(/^\[!(?:note|tip|warning)\](?=\s|$)\s*/i, "");
      inQuote = true;
      return `${quote[1]}${rest}`;
    });
  const flat = lines
    .join("\n")
    .replace(new RegExp(MENTION, "g"), (_, label: string, kind: string) => (kind === "user" ? `@${label}` : label))
    .replace(/^\s*(?:#{1,6}|>|[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/[*`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, cut(flat, max - 1)).trimEnd()}…` : flat;
}

/** The text for people outside, who can't open what it links to: names in place of links, lines kept. */
export const outsideText = (text: string): string => unembed(text).replace(new RegExp(MENTION, "g"), (_, label: string) => label).trim();

/** The text for a guest, who mustn't learn what things here are called: people by name, anything else only by what it is. */
export const guestText = (text: string): string =>
  unembed(text)
    .replace(new RegExp(MENTION, "g"), (_, label: string, kind: string) => (kind === "user" ? `@${label}` : `(${kindLabel(kind)} only members can see)`))
    .trim();

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong" | "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; text: string }
  | ({ type: "mention" } & Mention);

export type CalloutTone = "note" | "tip" | "warning";
export type Block =
  | { type: "heading"; level: 1 | 2 | 3 | 4 | 5 | 6; children: Inline[] }
  | { type: "paragraph" | "quote"; children: Inline[] }
  | { type: "callout"; tone: CalloutTone; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "rule" }
  | ({ type: "embed" } & Embed)
  | { type: "list"; ordered: boolean; items: { checked: boolean | null; depth: number; children: Inline[] }[] };

const RULES: { re: RegExp; make: (m: RegExpExecArray) => Inline }[] = [
  { re: MENTION, make: (m) => ({ type: "mention", label: m[1]!, kind: m[2]!, id: m[3]! }) },
  { re: /`([^`\n]+)`/, make: (m) => ({ type: "code", text: m[1]! }) },
  // Only web and mail links: `javascript:` and friends stay plain text.
  { re: /\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:)[^\s)]+)\)/, make: (m) => ({ type: "link", text: m[1]!, href: m[2]! }) },
  { re: /https?:\/\/[^\s<>"')\]]*[^\s<>"')\].,;:!?]/, make: (m) => ({ type: "link", text: m[0], href: m[0] }) },
  { re: /\*\*([^*\n]+)\*\*/, make: (m) => ({ type: "strong", children: parseInline(m[1]!) }) },
  { re: /(?<![\w*])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![\w*])/, make: (m) => ({ type: "em", children: parseInline(m[1]!) }) },
];

export function parseInline(text: string): Inline[] {
  const out: Inline[] = [];
  let rest = text;
  while (rest) {
    let best: { at: number; m: RegExpExecArray; make: (m: RegExpExecArray) => Inline } | null = null;
    for (const r of RULES) {
      const m = r.re.exec(rest);
      if (m && (!best || m.index < best.at)) best = { at: m.index, m, make: r.make };
    }
    if (!best) {
      out.push({ type: "text", text: rest });
      break;
    }
    if (best.at > 0) out.push({ type: "text", text: rest.slice(0, best.at) });
    out.push(best.make(best.m));
    rest = rest.slice(best.at + best.m[0].length);
  }
  return out;
}

export function parse(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", children: parseInline(para.join("\n")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fence) {
      flush();
      const marker = fence[1]!;
      const code: string[] = [];
      while (++i < lines.length) {
        const close = /^\s{0,3}(`{3,}|~{3,})/.exec(lines[i]!);
        if (close && close[1]![0] === marker[0] && close[1]!.length >= marker.length && lines[i]!.trim().slice(close[1]!.length).trim() === "") break;
        code.push(lines[i]!);
      }
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4 | 5 | 6, children: parseInline(heading[2]!) });
      continue;
    }
    if (/^\s*(?:-{3,}|\*{3,})\s*$/.test(line)) {
      flush();
      blocks.push({ type: "rule" });
      continue;
    }
    const embed = readEmbed(line);
    if (embed) {
      flush();
      blocks.push({ type: "embed", ...embed });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const text = [quote[1]!];
      while (i + 1 < lines.length && /^>/.test(lines[i + 1]!)) text.push(lines[++i]!.replace(/^>\s?/, ""));
      const marker = /^\s*\[!(note|tip|warning)\](?:\s+(.*))?$/i.exec(text[0] ?? "");
      if (marker) {
        const rest = marker[2]?.trim();
        const body = rest ? [rest, ...text.slice(1)] : text.slice(1);
        blocks.push({ type: "callout", tone: marker[1]!.toLowerCase() as CalloutTone, children: parseInline(body.join("\n")) });
      } else blocks.push({ type: "quote", children: parseInline(text.join("\n")) });
      continue;
    }
    const item = /^(\s*)(?:([-*])|\d{1,9}\.)\s+(?:\[([ xX])\]\s+)?(.*)$/.exec(line);
    if (item) {
      flush();
      const ordered = item[2] === undefined;
      const last = blocks.at(-1);
      const list = last?.type === "list" && last.ordered === ordered && i > 0 && lines[i - 1]!.trim() ? last : null;
      const entry = { checked: item[3] === undefined ? null : item[3] !== " ", depth: Math.min(4, Math.floor(item[1]!.length / 2)), children: parseInline(item[4]!) };
      if (list) list.items.push(entry);
      else blocks.push({ type: "list", ordered, items: [entry] });
      continue;
    }
    if (!line.trim()) flush();
    else para.push(line);
  }
  flush();
  return blocks;
}
