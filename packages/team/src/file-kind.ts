/** How a file can be shown on the page. Pure: shared by the server and the browser. */
import { isImage } from "./model";

/** `text`, `markdown`, `table` and `office` are read here and shown as words, so nothing in them can run. The others are shown by the browser. */
export type PreviewKind = "image" | "pdf" | "text" | "markdown" | "table" | "office";

/** The end of a name, in lower case and without its dot. */
export const extensionOf = (name: string): string => /\.([a-z0-9]{1,12})$/i.exec(name)?.[1]?.toLowerCase() ?? "";

const OFFICE = ["docx", "xlsx", "pptx", "odt", "ods", "odp"];
/** Never worth opening to look for text in. */
const NOT_TEXT = ["zip", "gz", "7z", "rar", "tar", "exe", "dmg", "iso", "mp3", "mp4", "mov", "wav", "avi", "mkv", "heic", "doc", "xls", "ppt", "psd", "woff", "woff2", "ttf"];

/**
 * How to try to show a file. `mime` comes from its content, and decides alone what the browser may show.
 * The name only picks how text is laid out, and whether it is text is found out by reading it.
 */
export function previewKind(mime: string, name: string): PreviewKind | null {
  if (isImage(mime)) return "image";
  if (mime === "application/pdf") return "pdf";
  const ext = extensionOf(name);
  if (OFFICE.includes(ext)) return "office";
  if (NOT_TEXT.includes(ext)) return null;
  return ext === "md" || ext === "markdown" ? "markdown" : ext === "csv" || ext === "tsv" ? "table" : "text";
}

/** The file's text, or null if it isn't any. `cut` when only its beginning was read, which may end inside a letter. */
export function readText(bytes: Uint8Array, cut = false): string | null {
  const utf16 = bytes[0] === 0xff && bytes[1] === 0xfe ? "utf-16le" : bytes[0] === 0xfe && bytes[1] === 0xff ? "utf-16be" : null;
  try {
    const text = new TextDecoder(utf16 ?? "utf-8", { fatal: true }).decode(bytes, { stream: cut });
    // Letters, line ends and tabs. Any other control character means it's something else.
    return /[\u0000-\u0008\u000e-\u001a\u001c-\u001f]/.test(text) ? null : text;
  } catch {
    return null;
  }
}

export const FILE_SORTS = { name: "Name", updated: "Last changed", size: "Size", type: "Type", owner: "Who added it" } as const;
export type FileSort = keyof typeof FILE_SORTS;
export const isFileSort = (v: unknown): v is FileSort => typeof v === "string" && Object.hasOwn(FILE_SORTS, v);

/** The part of a text around the first place it says `q`, on one line, or null if it doesn't. */
export function around(text: string, q: string, room = 60): string | null {
  const at = text.toLowerCase().indexOf(q.toLowerCase());
  if (at < 0) return null;
  const from = Math.max(0, at - room);
  const to = Math.min(text.length, at + q.length + room);
  return `${from ? "…" : ""}${text.slice(from, to).replace(/\s+/g, " ").trim()}${to < text.length ? "…" : ""}`;
}

/** A name for a file in a folder being put in a zip, different from the ones `taken` already. */
export function freeName(name: string, taken: Set<string>): string {
  const dot = name.lastIndexOf(".");
  const [base, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); n++) free = `${base} (${n})${ext}`;
  taken.add(free.toLowerCase());
  return free;
}
