/** Splits a mail into what's new and the earlier messages quoted under it. */
export function splitQuote(text: string): { body: string; quote: string } {
  const lines = text.replace(/\r\n?/g, "\n").trim().split("\n");
  let end = lines.length;
  // Quoted lines and blanks at the very end…
  while (end > 0 && (/^\s*>/.test(lines[end - 1]!) || !lines[end - 1]!.trim())) end--;
  if (end === lines.length || !lines.slice(end).some((l) => l.trim())) return { body: lines.join("\n"), quote: "" };
  // …and the "On <date>, <person> wrote:" above them, which some programs wrap over two lines.
  if (/:\s*$/.test(lines[end - 1] ?? "")) {
    const start = /^\s*On\b/.test(lines[end - 1]!) ? end - 1 : /^\s*On\b/.test(lines[end - 2] ?? "") ? end - 2 : end;
    end = start;
  }
  return { body: lines.slice(0, end).join("\n").trim(), quote: lines.slice(end).join("\n").trim() };
}
