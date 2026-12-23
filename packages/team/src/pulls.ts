import type { PullChecks, PullState } from "./model";

/** GitHub pull requests by their address. The ID is `owner/repo/number`, so the browser and the server work out the same one. */
const PULL = /https:\/\/github\.com\/([a-z\d](?:[a-z\d-]{0,38}))\/([\w.-]{1,100})\/pull\/([1-9]\d{0,8})(?![\w-])/i;
/** In one text. Past that it's a list, not a link. */
const MOST = 20;

const idOf = (m: RegExpMatchArray): string | null => (/^\.+$/.test(m[2]!) ? null : `${m[1]}/${m[2]}/${m[3]}`.toLowerCase());

/** The pull request an address is for, whichever of its pages it's to. */
export function readPull(href: string): string | null {
  const m = PULL.exec(href.trim());
  return m?.index === 0 && /^\S+$/.test(href.trim()) ? idOf(m) : null;
}
export const findPulls = (text: string): string[] => [...new Set([...text.matchAll(new RegExp(PULL, "gi"))].flatMap((m) => idOf(m) ?? []))].slice(0, MOST);

export const pullName = (id: string): string => id.replace(/\/(\d+)$/, "#$1");
export const pullHref = (id: string): string => `https://github.com/${id.replace(/\/(\d+)$/, "/pull/$1")}`;

/** The class for how one is going. Failed checks matter most while it's still open. */
export const pullClass = (p: { state: PullState; checks: PullChecks }): string => `pull pull--${(p.state === "open" || p.state === "draft") && p.checks === "failing" ? "failing" : p.state}`;
