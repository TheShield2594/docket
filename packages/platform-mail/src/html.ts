/** Plain HTML for messages. It loads nothing when it's opened. */
import type { Message } from "./index";

export const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export const page = (body: string): string => `<!DOCTYPE html><html lang="en"><body style="font-family:sans-serif;font-size:16px;line-height:1.5;max-width:40em">${body}</body></html>`;
export const link = (url: string, words: string): string => `<a href="${esc(url)}">${esc(words)}</a>`;

interface Place {
  url: string;
  words: string;
}
/** A short message to someone here, with one place to go and a link that turns messages like it off. */
export function writeNotice(n: { to: string; subject: string; lines: string[]; items?: Place[] | undefined; open: Place; off: Place }): Omit<Message, "id"> {
  const items = n.items ?? [];
  return {
    to: n.to,
    subject: n.subject,
    text: [...n.lines, ...(items.length ? [items.map((i) => `- ${i.words}\n  ${i.url}`).join("\n")] : []), `${n.open.words}: ${n.open.url}`, `${n.off.words}: ${n.off.url}`].join("\n\n"),
    html: page(`${n.lines.map((l) => `<p>${esc(l)}</p>`).join("")}${items.length ? `<ul>${items.map((i) => `<li>${link(i.url, i.words)}</li>`).join("")}</ul>` : ""}<p>${link(n.open.url, n.open.words)}</p><p><small>${link(n.off.url, n.off.words)}</small></p>`),
    unsubscribeUrl: n.off.url,
  };
}
