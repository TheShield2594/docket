/** Heading outline and mention context snippets for notes. Pure; no DOM or Node imports. */

export interface OutlineHeading {
  /** 1 to 6. */
  level: number;
  text: string;
  /** 1-based line number in the Markdown source, for jumping in the editor. */
  line: number;
}

const MENTION_RE = /@\[([^\]\n]{1,200})\]\(([a-z]{2,16}):([A-Za-z0-9_]{1,64})\)/g;

function readable(text: string): string {
  return text
    .replace(MENTION_RE, (_all, label: string, kind: string) => (kind === "user" ? `@${label}` : label))
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=$|[\s).,!?:;])/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Every Markdown heading in order, skipping anything inside fenced code
 * blocks. Each heading's `line` is 1-based, matching CodeMirror's lines.
 */
export function extractOutline(markdown: string): OutlineHeading[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const out: OutlineHeading[] = [];
  let fence: { char: string; length: number } | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const fenceMatch = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (!fence) fence = { char: marker[0]!, length: marker.length };
      else if (marker[0] === fence.char && marker.length >= fence.length && line.trim().slice(marker.length).trim() === "") fence = null;
      continue;
    }
    if (fence) continue;
    const heading = /^\s{0,3}(#{1,6})\s+(.+?)(?:\s+#+)?\s*$/.exec(line);
    if (!heading) continue;
    const text = readable(heading[2]!);
    if (text) out.push({ level: heading[1]!.length, text, line: i + 1 });
  }
  return out;
}

const escapeRe = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A short one-line excerpt of `markdown` around the mention of `kind:id`, with
 * surrounding words when there's room. Empty when the text doesn't mention it.
 */
export function excerptAroundMention(markdown: string, kind: string, id: string, radius = 80): string {
  const source = markdown.replace(/\r\n?/g, "\n");
  const target = new RegExp(`@\\[[^\\]\\n]{1,200}\\]\\(${escapeRe(kind)}:${escapeRe(id)}\\)`);
  const found = target.exec(source);
  if (!found) return "";

  const before = Math.max(0, found.index - Math.max(0, radius));
  const after = Math.min(source.length, found.index + found[0].length + Math.max(0, radius));
  let start = before;
  let end = after;
  if (start > 0 && !/\s/.test(source.charAt(start - 1))) {
    const space = source.indexOf(" ", start);
    if (space !== -1 && space < found.index) start = space + 1;
  }
  if (end < source.length && !/\s/.test(source.charAt(end))) {
    const space = source.lastIndexOf(" ", end);
    if (space !== -1 && space > found.index + found[0].length) end = space;
  }
  // Never cut a neighbouring mention in half: an incomplete token can't be shortened.
  for (const mention of source.matchAll(new RegExp(MENTION_RE.source, "g"))) {
    const from = mention.index;
    const to = from + mention[0].length;
    if (start > from && start < to) start = from;
    if (end > from && end < to) end = to;
  }
  const snippet = readable(
    source
      .slice(start, end)
      .replace(/^\s*(?:#{1,6}|>|[-*]|\d+\.)\s+(?:\[[ xX]\]\s+)?/gm, "")
      .replace(/\s*\n+\s*/g, " "),
  );
  if (!snippet) return "";
  const lead = start > 0 && source.slice(0, start).trim() ? "…" : "";
  const tail = end < source.length && source.slice(end).trim() ? "…" : "";
  return `${lead}${snippet}${tail}`;
}
