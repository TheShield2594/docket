import { isRow, type Value } from "./values";

export type TemplatePart =
  | { type: "text"; text: string }
  /** `offset` is where the trimmed expression starts; `start`/`end` cover the whole `{{ … }}`. */
  | { type: "expr"; source: string; offset: number; start: number; end: number };

/**
 * Splits text with `{{ expr }}` placeholders into parts. `offset` is where the
 * expression starts in the original text. An unclosed `{{` is kept as text;
 * `findUnclosedPlaceholder` reports it when the form is saved.
 */
export function parseTemplate(text: string): TemplatePart[] {
  const parts: TemplatePart[] = [];
  let i = 0;
  while (i < text.length) {
    const open = text.indexOf("{{", i);
    const close = open === -1 ? -1 : text.indexOf("}}", open + 2);
    if (open === -1 || close === -1) {
      parts.push({ type: "text", text: text.slice(i) });
      break;
    }
    if (open > i) parts.push({ type: "text", text: text.slice(i, open) });
    const raw = text.slice(open + 2, close);
    const lead = raw.length - raw.trimStart().length;
    parts.push({ type: "expr", source: raw.trim(), offset: open + 2 + lead, start: open, end: close + 2 });
    i = close + 2;
  }
  return parts;
}

export function hasPlaceholders(text: string): boolean {
  return parseTemplate(text).some((p) => p.type === "expr");
}

/** Position of a `{{` with no matching `}}`, or -1. */
export function findUnclosedPlaceholder(text: string): number {
  let i = 0;
  for (;;) {
    const open = text.indexOf("{{", i);
    if (open === -1) return -1;
    const close = text.indexOf("}}", open + 2);
    if (close === -1) return open;
    i = close + 2;
  }
}

/** Formats a value for display inside text. Empty values render as nothing. */
export function formatValue(value: Value): string {
  if (value === null) return "";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.filter((v) => v !== null && !isRow(v)).map(formatValue).filter(Boolean).join(", ");
  return "";
}

/**
 * Fills placeholders using `evaluate`. Returns plain text: the renderer is
 * responsible for escaping it (React does this by default).
 */
export function renderTemplate(text: string, evaluate: (source: string) => Value): string {
  return parseTemplate(text)
    .map((part) => (part.type === "text" ? part.text : part.source ? formatValue(evaluate(part.source)) : ""))
    .join("");
}
