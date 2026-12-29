import { mentionToken } from "@platform/team/text";

/** What's selected on the page as text, with who and what it mentions still in it. Names alone don't say which Ann. */
export function selectedText(): string {
  const chosen = window.getSelection();
  if (!chosen?.rangeCount || chosen.isCollapsed) return "";
  const range = chosen.getRangeAt(0).cloneRange();
  const linkAt = (n: Node) => (n instanceof Element ? n : n.parentElement)?.closest('a[href^="/go/"]');
  // Part of a mention is all of it.
  const [first, last] = [linkAt(range.startContainer), linkAt(range.endContainer)];
  if (first) range.setStartBefore(first);
  if (last) range.setEndAfter(last);
  const copy = document.createElement("div");
  copy.append(range.cloneContents());
  for (const a of copy.querySelectorAll<HTMLAnchorElement>('a[href^="/go/"]')) {
    const [kind, id] = a.getAttribute("href")!.slice(4).split("/");
    if (kind && id) a.replaceWith(mentionToken({ kind, id, label: (a.textContent ?? "").replace(kind === "user" ? /^@/ : /^$/, "") }));
  }
  // Only something on the page has its lines apart.
  copy.style.cssText = "position: fixed; left: -9999px; width: 1000px";
  document.body.append(copy);
  const text = copy.innerText;
  copy.remove();
  return text;
}

/** Set by an editor while someone writes in it, to give what's selected as it's written. */
let written: (() => string) | null = null;
export function giveSelection(get: () => string): () => void {
  written = get;
  return () => {
    if (written === get) written = null;
  };
}

/** What's selected inside part of a page. What an editor has selected counts even when it's not what's focused. */
export function chosenText(inside: Element | null): string {
  const at = window.getSelection()?.anchorNode;
  const editor = inside?.querySelector(".cm-content");
  if (at && inside?.contains(at) && !editor?.contains(at)) {
    const text = selectedText().trim();
    if (text) return text;
  }
  return editor?.checkVisibility() ? (written?.() ?? "") : "";
}
