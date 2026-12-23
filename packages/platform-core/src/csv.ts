/** Reading and writing CSV, safely for whoever opens it in a spreadsheet. */

/** With any apostrophes already in front, so that taking one off again gives back exactly what was there. */
const FORMULA = /^'*[=+\-@\t\r]/;

/**
 * One CSV field. Text that a spreadsheet would run as a formula (starting
 * with = + - @, tab or carriage return) gets a leading apostrophe, so nobody
 * can plant a formula in someone else's spreadsheet. Numbers are left alone.
 */
export function csvField(value: string): string {
  const safe = FORMULA.test(value) && !/^[+-]?\d+(\.\d+)?$/.test(value) ? `'${value}` : value;
  // Semicolons and tabs too: a program that splits on those would read the file wrong.
  return /[",;\t\r\n]/.test(safe) || safe !== safe.trim() ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** RFC 4180 CSV with CRLF line ends and a byte-order mark so spreadsheet apps read it as UTF-8. */
export function toCsv(rows: string[][]): string {
  return "\ufeff" + rows.map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** Text from a file's bytes: UTF-8, or what older spreadsheets save as. */
export function csvText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder("utf-16le").decode(bytes);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

/**
 * The rows of a CSV file separated by commas, semicolons or tabs, whichever its
 * first line uses. Empty lines are left out, and the apostrophe `csvField` adds
 * is taken off again. Null if a quote is never closed.
 */
export function parseCsv(input: string): string[][] | null {
  const text = input.replace(/^\ufeff/, "");
  const first = (/^(?:"(?:[^"]|"")*"|[^"\r\n])*/.exec(text)?.[0] ?? "").replace(/"(?:[^"]|"")*"/g, "");
  const times = (c: string) => first.split(c).length;
  const separator = [",", ";", "\t"].reduce((best, c) => (times(c) > times(best) ? c : best));
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let closed = false;
  const endField = () => {
    row.push(field[0] === "'" && FORMULA.test(field.slice(1)) ? field.slice(1) : field);
    field = "";
    closed = false;
  };
  const endRow = () => {
    endField();
    if (row.some((f) => f !== "")) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') field += text[++i];
      else [quoted, closed] = [false, true];
    } else if (c === '"' && field === "" && !closed) quoted = true;
    else if (c === separator) endField();
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else field += c;
  }
  if (quoted) return null;
  if (field !== "" || row.length) endRow();
  return rows;
}
