/**
 * The text format used everywhere people write: a small, safe subset of
 * Markdown plus mentions. Mentions are stored as `@[Label](kind:id)`, so a
 * link keeps working when the thing it points at is renamed.
 *
 * `parse` returns plain data, never HTML, so nothing anyone types can become markup.
 */

import { kindLabel } from "../model";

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
/** An image from the files here, on a line of its own: `!@[Name](file:id)`. */
const PICTURE = /^[ \t]*!(@\[([^\]\n]{1,200})\]\(file:([A-Za-z0-9_]{1,64})\))[ \t]*$/;
export const pictureToken = (p: { label: string; id: string }): string => `!${mentionToken({ ...p, kind: "file" })}`;
export function readPicture(line: string): { label: string; id: string } | null {
  const m = PICTURE.exec(line);
  return m && { label: m[2]!, id: m[3]! };
}

/** The kinds of callout, written as `> [!tip] A title` with the rest in the quote. */
export const CALLOUTS = { note: "Note", tip: "Tip", important: "Important", warning: "Warning", caution: "Caution" } as const;
export type Callout = keyof typeof CALLOUTS;
const CALLOUT = /^>\s?\[!(note|tip|important|warning|caution)\][ \t]*(.*)$/i;
/** Something to open and close: `+++ A title`, what's in it, then `+++`. */
const TOGGLE = /^\+\+\+(?:[ \t]+(.*))?$/;

const EDGE = /^[ \t]*\|?[ \t]*:?-+:?[ \t]*(?:\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
/** Whether this is the line under a table's column names. */
export const isTableEdge = (line: string): boolean => line.includes("|") && EDGE.test(line);
/** The cells of a line of a table. A bar in a cell is written `\|`, and one in the name of a mention is part of it. */
export function tableCells(line: string): string[] {
  const cells = [""];
  let at = 0;
  const text = line.trim().replace(/^\|/, "");
  for (const m of text.matchAll(/\\\||@\[[^\]\n]{1,200}\]\([a-z]{2,16}:\w{1,64}\)|\|/g)) {
    cells[cells.length - 1] += text.slice(at, m.index) + (m[0] === "|" ? "" : m[0] === "\\|" ? "|" : m[0]);
    if (m[0] === "|") cells.push("");
    at = m.index + m[0].length;
  }
  cells[cells.length - 1] += text.slice(at);
  if (cells.length > 1 && !cells.at(-1)!.trim()) cells.pop();
  return cells.map((c) => c.trim());
}
export const tableLine = (cells: string[]): string => `| ${cells.map((c) => c.replace(/\s+/g, " ").trim().replace(/(@\[[^\]]*\]\([^)]*\))|\|/g, (_, token?: string) => token ?? "\\|")).join(" | ")} |`;
/** A table to write in a note. The first row has the names of the columns. */
export function tableText(rows: string[][]): string {
  const width = Math.max(...rows.map((r) => r.length));
  const full = rows.map((r) => tableLine(Array.from({ length: width }, (_, i) => r[i] ?? "")));
  return [full[0]!, `|${" --- |".repeat(width)}`, ...full.slice(1)].join("\n");
}

/** The same text with a plain link where a database or an image is shown. */
const unembed = (text: string): string => text.replace(new RegExp(EMBED, "gm"), "$1").replace(new RegExp(PICTURE, "gm"), "$1");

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

/** The text as one plain line, for previews and notifications. */
export function plainText(text: string, max = 160): string {
  const flat = unembed(text)
    .replace(/^>\s?\[!\w+\]|^\+\+\+(?=[ \t]|$)/gm, "")
    .split("\n")
    .flatMap((line) => (isTableEdge(line) ? [] : [/^\s*\|/.test(line) ? tableCells(line).filter(Boolean).join(", ") : line]))
    .join("\n")
    .replace(new RegExp(MENTION, "g"), (_, label: string, kind: string) => (kind === "user" ? `@${label}` : label))
    .replace(/^\s*(?:#{1,4}|>|[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, "")
    .replace(/[*`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return flat.length > max ? `${flat.slice(0, cut(flat, max - 1)).trimEnd()}…` : flat;
}

/** The text for people outside, who can't open what it links to: names in place of links, lines kept. */
export const outsideText = (text: string): string => unembed(text).replace(new RegExp(MENTION, "g"), (_, label: string) => label).trim();

/** The text for a guest, who mustn't learn what things here are called: people by name, anything else only by what it is. */
export const guestText = (text: string, /** Leaves images as they are, for somewhere that shows them. */ pictures = false): string =>
  text
    .split("\n")
    .map((line) => (pictures && readPicture(line) ? line : unembed(line).replace(new RegExp(MENTION, "g"), (_, label: string, kind: string) => (kind === "user" ? `@${label}` : `(${kindLabel(kind)} only members can see)`))))
    .join("\n")
    .trim();

export type Inline =
  | { type: "text"; text: string }
  | { type: "strong" | "em"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "link"; href: string; text: string }
  | ({ type: "mention" } & Mention);

export type Block =
  | { type: "heading"; level: 1 | 2 | 3 | 4; children: Inline[] }
  | { type: "paragraph" | "quote"; children: Inline[] }
  | { type: "code"; text: string }
  | { type: "rule" }
  | ({ type: "embed" } & Embed)
  | { type: "picture"; label: string; id: string }
  | { type: "callout"; kind: Callout; title: Inline[]; blocks: Block[] }
  | { type: "toggle"; title: Inline[]; blocks: Block[] }
  | { type: "table"; align: ("left" | "center" | "right" | null)[]; head: Inline[][]; rows: Inline[][][] }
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

/** How deep callouts and toggles go inside each other. Past that they're text. */
const DEEPEST = 5;

export function parse(source: string, depth = 0): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  const flush = () => {
    if (para.length) blocks.push({ type: "paragraph", children: parseInline(para.join("\n")) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    if (/^```/.test(line)) {
      flush();
      const code: string[] = [];
      while (++i < lines.length && !/^```\s*$/.test(lines[i]!)) code.push(lines[i]!);
      blocks.push({ type: "code", text: code.join("\n") });
      continue;
    }
    const heading = /^(#{1,4})\s+(.+)$/.exec(line);
    if (heading) {
      flush();
      blocks.push({ type: "heading", level: heading[1]!.length as 1 | 2 | 3 | 4, children: parseInline(heading[2]!) });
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
    const picture = readPicture(line);
    if (picture) {
      flush();
      blocks.push({ type: "picture", ...picture });
      continue;
    }
    if (line.includes("|") && isTableEdge(lines[i + 1] ?? "") && tableCells(line).length === tableCells(lines[i + 1]!).length) {
      flush();
      const head = tableCells(line);
      const align = tableCells(lines[++i]!).map((c) => (/^:.*:$/.test(c) ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : null));
      const rows: Inline[][][] = [];
      // Rows have as many cells as there are columns, whatever was written.
      while (lines[i + 1]?.includes("|")) {
        const cells = tableCells(lines[++i]!);
        rows.push(head.map((_, c) => parseInline(cells[c] ?? "")));
      }
      blocks.push({ type: "table", align, head: head.map(parseInline), rows });
      continue;
    }
    const callout = depth < DEEPEST ? CALLOUT.exec(line) : null;
    if (callout) {
      flush();
      const text: string[] = [];
      while (i + 1 < lines.length && /^>/.test(lines[i + 1]!)) text.push(lines[++i]!.replace(/^>\s?/, ""));
      blocks.push({ type: "callout", kind: callout[1]!.toLowerCase() as Callout, title: parseInline(callout[2]!.trim()), blocks: parse(text.join("\n"), depth + 1) });
      continue;
    }
    const toggle = depth < DEEPEST ? TOGGLE.exec(line)?.[1]?.trim() : undefined;
    if (toggle) {
      flush();
      const text: string[] = [];
      // One that's never closed has everything after it.
      for (let open = 1, code = false; i + 1 < lines.length; ) {
        const next = lines[++i]!;
        if (/^```/.test(next)) code = !code;
        const mark = code ? null : TOGGLE.exec(next);
        if (mark) open += mark[1]?.trim() ? 1 : -1;
        if (!open) break;
        text.push(next);
      }
      blocks.push({ type: "toggle", title: parseInline(toggle), blocks: parse(text.join("\n"), depth + 1) });
      continue;
    }
    const quote = /^>\s?(.*)$/.exec(line);
    if (quote) {
      flush();
      const text = [quote[1]!];
      while (i + 1 < lines.length && /^>/.test(lines[i + 1]!)) text.push(lines[++i]!.replace(/^>\s?/, ""));
      blocks.push({ type: "quote", children: parseInline(text.join("\n")) });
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
