/**
 * Writing mail: the formatting toolbar's small edits, signatures, reusable snippets,
 * and a safe Markdown subset rendered as HTML and a clean plain-text fallback. Pure,
 * so the compose form and the outbox use exactly the same rules.
 */

/* ---- Formatting toolbar ---- */

export type ComposeFormat = "bold" | "italic" | "link" | "bullet" | "quote";

export interface SelectionEdit {
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

export interface TextRange {
  start: number;
  end: number;
}

function bounds(text: string, start: number, end: number): [number, number] {
  const s = Math.max(0, Math.min(start, text.length));
  return [s, Math.max(s, Math.min(end, text.length))];
}

function wrapSelection(text: string, start: number, end: number, marker: string, placeholder: string): SelectionEdit {
  const [s, e] = bounds(text, start, end);
  const inner = text.slice(s, e);
  const before = text.slice(Math.max(0, s - marker.length), s) === marker;
  const after = text.slice(e, e + marker.length) === marker;
  // Don't mistake one star of **bold** for an italic marker.
  const adjacentDouble = marker.length === 1 && (text[s - 2] === marker || text[e + 1] === marker);
  if (before && after && !adjacentDouble) {
    return {
      text: text.slice(0, s - marker.length) + inner + text.slice(e + marker.length),
      selectionStart: s - marker.length,
      selectionEnd: e - marker.length,
    };
  }
  if (inner.length >= marker.length * 2 && inner.startsWith(marker) && inner.endsWith(marker)) {
    const unwrapped = inner.slice(marker.length, inner.length - marker.length);
    return { text: text.slice(0, s) + unwrapped + text.slice(e), selectionStart: s, selectionEnd: s + unwrapped.length };
  }
  const content = inner || placeholder;
  const next = text.slice(0, s) + marker + content + marker + text.slice(e);
  return { text: next, selectionStart: s + marker.length, selectionEnd: s + marker.length + content.length };
}

function linkSelection(text: string, start: number, end: number, url: string | undefined): SelectionEdit {
  const [s, e] = bounds(text, start, end);
  const inner = text.slice(s, e);
  const unlinked = /^\[([^\]\n]+)\]\(([^)\n]+)\)$/.exec(inner);
  if (unlinked && (!url || url.trim() === "" || url.trim() === unlinked[2])) {
    const label = unlinked[1]!;
    return { text: text.slice(0, s) + label + text.slice(e), selectionStart: s, selectionEnd: s + label.length };
  }
  const clean = (url ?? "").trim();
  if (!clean) return { text, selectionStart: s, selectionEnd: e };
  const label = inner || "link text";
  const href = clean.replace(/\s+/g, "%20").replace(/\)/g, "%29");
  const markdown = `[${label}](${href})`;
  return { text: text.slice(0, s) + markdown + text.slice(e), selectionStart: s + 1, selectionEnd: s + 1 + label.length };
}

function prefixLines(text: string, start: number, end: number, prefix: string, prefixPattern: RegExp, stripPattern: RegExp): SelectionEdit {
  const [s, e] = bounds(text, start, end);
  const lineStart = text.lastIndexOf("\n", s - 1) + 1;
  // A selection ending exactly at the next line's start doesn't include that line.
  const effectiveEnd = e > s && text[e - 1] === "\n" ? e - 1 : e;
  const nextBreak = text.indexOf("\n", effectiveEnd);
  const lineEnd = nextBreak === -1 ? text.length : nextBreak;
  const block = text.slice(lineStart, lineEnd);
  if (!block.trim() && s === e) {
    const next = text.slice(0, lineStart) + prefix + text.slice(lineStart);
    return { text: next, selectionStart: lineStart + prefix.length, selectionEnd: lineStart + prefix.length };
  }
  const lines = block.split("\n");
  const nonEmpty = lines.filter((l) => l.trim() !== "");
  const allPrefixed = nonEmpty.length > 0 && nonEmpty.every((l) => prefixPattern.test(l));
  const nextLines = lines.map((line) => {
    if (!line.trim()) return line;
    if (allPrefixed) return line.replace(stripPattern, "$1");
    return `${prefix}${line.replace(stripPattern, "$1")}`;
  });
  const nextBlock = nextLines.join("\n");
  return {
    text: text.slice(0, lineStart) + nextBlock + text.slice(lineEnd),
    selectionStart: lineStart,
    selectionEnd: lineStart + nextBlock.length,
  };
}

/** Applies one formatting toolbar action to the selected part of a message. */
export function applyFormat(format: ComposeFormat, text: string, start: number, end: number, url?: string): SelectionEdit {
  if (format === "bold") return wrapSelection(text, start, end, "**", "bold text");
  if (format === "italic") return wrapSelection(text, start, end, "*", "italic text");
  if (format === "link") return linkSelection(text, start, end, url);
  if (format === "bullet") return prefixLines(text, start, end, "- ", /^\s*[-*]\s+/, /^(\s*)(?:[-*]\s+)?/);
  return prefixLines(text, start, end, "> ", /^\s*>\s?/, /^(\s*)(?:>\s?)?/);
}

/* ---- Signatures and snippets ---- */

/** A signature as it's kept: normal line endings, no trailing spaces, no blank edges. */
export function formatSignature(signature: string | null | undefined): string {
  if (!signature) return "";
  return signature
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .replace(/^\n+|\n+$/g, "");
}

/** Whether the message already ends with this signature. */
export function hasSignature(text: string, signature: string | null | undefined): boolean {
  const sig = formatSignature(signature);
  if (!sig) return false;
  const normalized = text.replace(/\r\n?/g, "\n").replace(/\s+$/, "");
  if (normalized === sig) return true;
  return normalized.endsWith(`\n${sig}`);
}

/** Appends the signature with a blank line between it and what was written, unless it's there already. */
export function appendSignature(text: string, signature: string | null | undefined): string {
  const sig = formatSignature(signature);
  if (!sig) return text;
  const normalized = text.replace(/\r\n?/g, "\n");
  if (hasSignature(normalized, sig)) return normalized;
  const body = normalized.replace(/\s+$/, "");
  return body ? `${body}\n\n${sig}` : sig;
}

/** Takes the signature off the end of a message, if it's there. Leaves the person's own trailing text alone otherwise. */
export function removeSignature(text: string, signature: string | null | undefined): string {
  const sig = formatSignature(signature);
  if (!sig) return text;
  const normalized = text.replace(/\r\n?/g, "\n");
  const trimmed = normalized.replace(/\s+$/, "");
  if (trimmed === sig) return "";
  if (!trimmed.endsWith(`\n${sig}`)) return text;
  let cut = trimmed.length - sig.length;
  while (cut > 0 && trimmed[cut - 1] === "\n") cut--;
  return trimmed.slice(0, cut).replace(/[ \t]+$/, "");
}

/** Turns the signature on or off in a message. */
export function toggleSignature(text: string, signature: string | null | undefined, include: boolean): string {
  return include ? appendSignature(text, signature) : removeSignature(text, signature);
}

/** Inserts a snippet body at the selection (or at the end), separated cleanly from surrounding text. */
export function insertSnippet(text: string, body: string, range?: TextRange): SelectionEdit {
  const [s, e] = range ? bounds(text, range.start, range.end) : bounds(text, text.length, text.length);
  const snippet = body.replace(/\r\n?/g, "\n").trim();
  if (!snippet) return { text, selectionStart: s, selectionEnd: e };
  const before = text.slice(0, s);
  const after = text.slice(e);
  const gapBefore = before.length > 0 && !before.endsWith("\n") ? "\n\n" : "";
  const gapAfter = after.length > 0 && !after.startsWith("\n") ? "\n\n" : "";
  const next = before + gapBefore + snippet + gapAfter + after;
  const start = before.length + gapBefore.length;
  return { text: next, selectionStart: start, selectionEnd: start + snippet.length };
}

/** The subject a snippet supplies on a new message, or null when it shouldn't replace one. */
export function snippetSubject(templateSubject: string, isNewCompose: boolean): string | null {
  const subject = templateSubject.replace(/[\r\n]+/g, " ").trim();
  return isNewCompose && subject ? subject : null;
}

/* ---- Safe Markdown subset to HTML and text ---- */

/** Escapes text and attribute values so nothing in the source can become markup. */
export function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
}

/** An http, https, mailto or tel address, or null. Addresses without a scheme are taken as https. */
export function safeUrl(value: string): string | null {
  const raw = value.trim();
  if (!raw) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(raw) ? raw : `https://${raw}`);
    return ["http:", "https:", "mailto:", "tel:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

function findClosing(input: string, from: number, marker: string): number {
  if (marker.length === 2) {
    const index = input.indexOf(marker, from);
    return index > from ? index : -1;
  }
  let index = from;
  for (;;) {
    index = input.indexOf(marker, index);
    if (index === -1) return -1;
    const before = input[index - 1];
    const after = input[index + 1] ?? "";
    const partOfDouble = before === marker || after === marker;
    const insideWord = marker === "_" && /\w/.test(after);
    if (!partOfDouble && !insideWord && index > from) return index;
    index += 1;
  }
}

function renderInline(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "*" || ch === "_") {
      const double = input[i + 1] === ch;
      const marker = double ? ch + ch : ch;
      if (ch === "_" && i > 0 && /\w/.test(input[i - 1]!)) {
        out += escapeHtml(ch);
        i++;
        continue;
      }
      const close = findClosing(input, i + marker.length, marker);
      if (close !== -1) {
        const inner = input.slice(i + marker.length, close);
        if (inner.trim()) {
          out += double ? `<strong>${renderInline(inner)}</strong>` : `<em>${renderInline(inner)}</em>`;
          i = close + marker.length;
          continue;
        }
      }
      out += escapeHtml(ch);
      i++;
      continue;
    }
    if (ch === "[") {
      const closeLabel = input.indexOf("]", i + 1);
      if (closeLabel !== -1 && input[closeLabel + 1] === "(") {
        const closeUrl = input.indexOf(")", closeLabel + 2);
        if (closeUrl !== -1) {
          const label = input.slice(i + 1, closeLabel);
          const url = safeUrl(input.slice(closeLabel + 2, closeUrl));
          if (url) {
            out += `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${renderInline(label)}</a>`;
          } else {
            out += renderInline(label);
          }
          i = closeUrl + 1;
          continue;
        }
      }
      out += "[";
      i++;
      continue;
    }
    let next = input.length;
    for (let j = i + 1; j < input.length; j++) {
      if (input[j] === "*" || input[j] === "_" || input[j] === "[") {
        next = j;
        break;
      }
    }
    const chunk = input.slice(i, next);
    out += escapeHtml(chunk);
    i = next;
  }
  return out;
}

/** Renders the safe Markdown subset to an HTML fragment. Raw HTML in the message is escaped. */
export function markdownToHtml(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  if (!normalized.trim()) return "";
  const lines = normalized.split("\n");
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) {
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const parts: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i]!)) {
        parts.push(lines[i]!.replace(/^\s*>\s?/, ""));
        i++;
      }
      out.push(`<blockquote><p>${parts.map((p) => renderInline(p)).join("<br>")}</p></blockquote>`);
      continue;
    }
    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        items.push(lines[i]!.replace(/^\s*[-*]\s+/, ""));
        i++;
      }
      out.push(`<ul>${items.map((item) => `<li>${renderInline(item)}</li>`).join("")}</ul>`);
      continue;
    }
    const paragraph: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^\s*>\s?/.test(lines[i]!) && !/^\s*[-*]\s+/.test(lines[i]!)) {
      paragraph.push(lines[i]!);
      i++;
    }
    out.push(`<p>${paragraph.map((p) => renderInline(p)).join("<br>")}</p>`);
  }
  return out.join("");
}

function renderInlineText(input: string): string {
  let out = "";
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === "*" || ch === "_") {
      const double = input[i + 1] === ch;
      const marker = double ? ch + ch : ch;
      if (ch === "_" && i > 0 && /\w/.test(input[i - 1]!)) {
        out += ch;
        i++;
        continue;
      }
      const close = findClosing(input, i + marker.length, marker);
      if (close !== -1) {
        const inner = input.slice(i + marker.length, close);
        if (inner.trim()) {
          out += renderInlineText(inner);
          i = close + marker.length;
          continue;
        }
      }
      out += ch;
      i++;
      continue;
    }
    if (ch === "[") {
      const closeLabel = input.indexOf("]", i + 1);
      if (closeLabel !== -1 && input[closeLabel + 1] === "(") {
        const closeUrl = input.indexOf(")", closeLabel + 2);
        if (closeUrl !== -1) {
          const label = renderInlineText(input.slice(i + 1, closeLabel));
          const raw = input.slice(closeLabel + 2, closeUrl).trim();
          const url = safeUrl(raw);
          const shown = url ? (url === label || raw === label ? label : `${label} (${raw})`) : label;
          out += shown;
          i = closeUrl + 1;
          continue;
        }
      }
      out += "[";
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

/** A clean plain-text fallback for the formatted message: Markdown markers removed, links readable, structure kept. */
export function markdownToText(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n");
  return normalized
    .split("\n")
    .map((line) => {
      const quoted = /^\s*>\s?(.*)$/.exec(line);
      if (quoted) return `> ${renderInlineText(quoted[1]!)}`;
      const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
      if (bullet) return `- ${renderInlineText(bullet[1]!)}`;
      return renderInlineText(line);
    })
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Whether a message uses any of the formatting the rich preview and HTML part understand. */
export function hasFormatting(markdown: string): boolean {
  return /(?:\*\*|__)(?=\S)[\s\S]*?\S(?:\*\*|__)|(?:^|[^\w*])[*_](?=\S)[^*_\n]*?\S[*_]|\[[^\]\n]+\]\([^)\s]+\)|^[ \t]*[-*][ \t]+\S|^[ \t]*>[ \t]?/m.test(markdown);
}

/** The HTML part and clean plain-text fallback for a formatted message. */
export function renderMailBody(markdown: string): { text: string; html: string } {
  return { text: markdownToText(markdown), html: markdownToHtml(markdown) };
}
