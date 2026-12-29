/**
 * The words in an Office or OpenDocument file. Only its text is read, by looking for the few tags
 * that hold it: there's no XML parser to be tricked into fetching or expanding anything, and
 * macros, pictures and links to elsewhere are never looked at.
 */
import { unzip } from "./zip";

/** One part of a document: a page of text, a sheet or a slide. */
export interface OfficePart {
  title: string | null;
  lines?: string[];
  rows?: string[][];
}
const PARTS = 50;
const LINES = 5000;
const ROWS = 500;
const COLUMNS = 50;
/** Characters in one cell, and in all of a document. One long text can be in thousands of cells of a very small file. */
const CELL = 1000;
const ALL = 2_000_000;

/** What may still be read of a document, and whether anything had to be left out. */
class Room {
  left = ALL;
  cut = false;
  take(text: string, most = Infinity): string {
    const some = text.slice(0, Math.min(most, this.left));
    if (some.length < text.length) this.cut = true;
    this.left -= some.length;
    return some;
  }
}

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const plain = (xml: string): string =>
  xml.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|lt|gt|quot|apos));/gi, (whole: string, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()]!;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 31 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });

/** Goes through tags and the text between them. Reads the file once, however it's made. */
function* tokens(xml: string): Generator<{ tag: string; open: boolean; close: boolean; attrs: string } | { text: string }> {
  for (let at = 0; at < xml.length; ) {
    const lt = xml.indexOf("<", at);
    if (lt < 0) break;
    if (lt > at) yield { text: xml.slice(at, lt) };
    const gt = xml.indexOf(">", lt);
    if (gt < 0) break;
    const inside = xml.slice(lt + 1, gt);
    const closing = inside.startsWith("/");
    const space = inside.search(/[\s/]/);
    const tag = closing ? inside.slice(1).trim() : space < 0 ? inside : inside.slice(0, space);
    yield { tag, open: !closing, close: closing || inside.endsWith("/"), attrs: space < 0 || closing ? "" : inside.slice(space) };
    at = gt + 1;
  }
}
const attr = (attrs: string, name: string): string | undefined => {
  const at = attrs.indexOf(` ${name}="`);
  if (at < 0) return undefined;
  const from = at + name.length + 3;
  const to = attrs.indexOf('"', from);
  return to < 0 ? undefined : plain(attrs.slice(from, to));
};

/** The paragraphs of a text, given the tags for one, for its words, and for a gap in them. */
function paragraphs(room: Room, xml: string, para: string[], words: string | null, gaps: string[]): string[] {
  const out: string[] = [];
  let line = "";
  let depth = 0;
  for (const t of tokens(xml)) {
    if ("text" in t) {
      if (depth > 0) line += plain(t.text);
    } else if (t.tag === words) depth += t.open && !t.close ? 1 : !t.open ? -1 : 0;
    else if (gaps.includes(t.tag) && t.open) line += " ";
    if ("tag" in t && para.includes(t.tag)) {
      // Without a tag for words, everything in a paragraph is some.
      if (words === null) depth += t.open && !t.close ? 1 : !t.open ? -1 : 0;
      if (t.close) {
        const full = line.trim();
        line = "";
        if (!full) continue;
        if (out.length >= LINES || !room.left) {
          room.cut = true;
          break;
        }
        out.push(room.take(full));
      }
    }
  }
  return out;
}

const columnOf = (ref: string): number => [.../^[A-Z]{1,3}/.exec(ref)?.[0] ?? ""].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
const inOrder = (names: string[], pattern: RegExp) =>
  names
    .flatMap((n) => (pattern.exec(n) ? [{ n, i: Number(pattern.exec(n)![1]) }] : []))
    .sort((a, b) => a.i - b.i)
    .map((x) => x.n);

function sharedStrings(xml: string): string[] {
  const out: string[] = [];
  let text = "";
  let on = false;
  for (const t of tokens(xml)) {
    if ("text" in t) text += on ? plain(t.text) : "";
    else if (t.tag === "t") on = t.open && !t.close;
    else if (t.tag === "si") {
      if (t.close) out.push(text);
      text = "";
    }
  }
  return out;
}
function sheet(room: Room, xml: string, shared: string[]): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = { at: 0, type: "", text: "" };
  let on = false;
  for (const t of tokens(xml)) {
    if ("text" in t) cell.text += on ? plain(t.text) : "";
    else if (t.tag === "row") {
      if (t.close) {
        if (row.some(Boolean)) {
          if (rows.length >= ROWS || !room.left) {
            room.cut = true;
            break;
          }
          rows.push(Array.from(row, (c) => room.take(c ?? "", CELL)));
        }
        row = [];
      }
    } else if (t.tag === "c") {
      if (t.open) {
        const ref = attr(t.attrs, "r");
        cell = { at: ref ? columnOf(ref) : row.length, type: attr(t.attrs, "t") ?? "", text: "" };
      }
      if (t.close && cell.at >= 0) {
        const text = cell.type === "s" ? (shared[Number(cell.text)] ?? "") : cell.type === "b" ? (cell.text === "1" ? "TRUE" : "FALSE") : cell.text;
        if (cell.at < COLUMNS) row[cell.at] = text;
        else if (text) room.cut = true;
      }
    } else if (t.tag === "v" || t.tag === "t") on = t.open && !t.close;
  }
  return rows;
}

function openSheets(room: Room, xml: string): OfficePart[] {
  const out: OfficePart[] = [];
  let rows: string[][] = [];
  let row: string[] = [];
  let text = "";
  let times = 1;
  let title: string | null = null;
  let inPara = 0;
  for (const t of tokens(xml)) {
    if ("text" in t) text += inPara > 0 ? plain(t.text) : "";
    else if (t.tag === "table:table") {
      if (t.open) [title, rows] = [attr(t.attrs, "table:name") ?? null, []];
      if (t.open && out.length >= PARTS) {
        room.cut = true;
        break;
      }
      if (t.close) out.push({ title, rows });
    } else if (t.tag === "table:table-row") {
      if (t.close && row.some(Boolean)) {
        if (rows.length < ROWS && room.left) rows.push(row.map((c) => room.take(c, CELL)));
        else room.cut = true;
      }
      row = [];
    } else if (t.tag === "table:table-cell" || t.tag === "table:covered-table-cell") {
      if (t.open) [text, times] = ["", Number(attr(t.attrs, "table:number-columns-repeated") ?? 1) || 1];
      // Sheets end with a cell repeated to the far edge.
      if (t.close) {
        if (text && row.length + times > COLUMNS) room.cut = true;
        for (let i = 0; i < times && row.length < COLUMNS; i++) row.push(text);
      }
    } else if (t.tag === "text:p") inPara += t.open && !t.close ? 1 : !t.open ? -1 : 0;
  }
  return out;
}

/** What's in the document, or null if it isn't one, is locked, or is damaged. `cut` when it's only the beginning. */
export function readOffice(bytes: Uint8Array): { parts: OfficePart[]; cut: boolean } | null {
  const room = new Room();
  const parts = partsOf(room, bytes);
  return parts && { parts, cut: room.cut };
}
/** The first of its sheets or slides. */
function first<T>(room: Room, all: T[]): T[] {
  if (all.length > PARTS) room.cut = true;
  return all.slice(0, PARTS);
}
function partsOf(room: Room, bytes: Uint8Array): OfficePart[] | null {
  const z = unzip(bytes);
  if (!z) return null;
  const doc = z.read("word/document.xml");
  if (doc !== null) return [{ title: null, lines: paragraphs(room, doc, ["w:p"], "w:t", ["w:tab", "w:br"]) }];
  const book = z.read("xl/workbook.xml");
  if (book !== null) {
    const names = new Map<string, string>();
    for (const t of tokens(book)) if ("tag" in t && t.tag === "sheet") names.set(attr(t.attrs, "r:id") ?? "", attr(t.attrs, "name") ?? "");
    // The book's list says which file each sheet is in.
    const where = new Map<string, string>();
    for (const t of tokens(z.read("xl/_rels/workbook.xml.rels") ?? "")) if ("tag" in t && t.tag === "Relationship") where.set(attr(t.attrs, "Id") ?? "", (attr(t.attrs, "Target") ?? "").replace(/^\/?(?:xl\/)?/, "xl/"));
    const shared = sharedStrings(z.read("xl/sharedStrings.xml") ?? "");
    return first(room, [...names]).flatMap(([id, title]) => {
      const xml = z.read(where.get(id) ?? "");
      return xml === null ? [] : [{ title, rows: sheet(room, xml, shared) }];
    });
  }
  const slides = first(room, inOrder(z.names, /^ppt\/slides\/slide(\d{1,5})\.xml$/));
  if (slides.length) return slides.map((n, i) => ({ title: `Slide ${i + 1}`, lines: paragraphs(room, z.read(n) ?? "", ["a:p"], "a:t", ["a:br"]) }));
  const open = z.read("content.xml");
  if (open === null) return null;
  if (open.includes("<office:spreadsheet")) return openSheets(room, open);
  return [{ title: null, lines: paragraphs(room, open, ["text:p", "text:h"], null, ["text:s", "text:tab", "text:line-break"]) }];
}

/** All of its words, for searching. */
export const officeText = (parts: OfficePart[]): string => parts.map((p) => [p.title ?? "", ...(p.lines ?? []), ...(p.rows ?? []).map((r) => r.filter(Boolean).join("\t"))].join("\n")).join("\n").trim();
