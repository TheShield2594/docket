/**
 * What a page linked to in chat is: its title, and what it says about itself. This
 * server asks for it once, with nothing about who linked to it, so people's browsers
 * ask nobody. Pictures are left out, as they'd come from somewhere else.
 */
import type { Session } from "@platform/auth";
import { checkTarget, guardedLookup, type Resolve, type TargetRules } from "@platform/core/target";
import { and, eq, gt, inArray, isNull, lt, sql } from "drizzle-orm";
import { convert } from "html-to-text";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { readPull } from "../pulls";
import { findLinks } from "../text/index";
import type { Chat } from "./chat";
import type { Core } from "./core";
import { channels, linkPreviews, messages } from "./db/schema";

export interface PreviewDeps {
  /** This app's own address, whose pages need a sign-in. */
  baseUrl?: string | undefined;
  /** For tests. Otherwise only the public internet can be reached, over HTTPS. */
  rules?: TargetRules | undefined;
  resolve?: Resolve | undefined;
}
export interface LinkPreview {
  url: string;
  title: string;
  description: string;
  site: string;
}

const PER_MESSAGE = 3;
const AT_ONCE = 10;
/** A page says what it is at its start. */
const READ = 256_000;
const REDIRECTS = 3;
const TIMEOUT_MS = 8000;
const DAY = 24 * 60 * 60_000;
const KEPT = 30 * DAY;

/** Links that may be secret, or that do something once they're opened: signing in, joining, confirming. Only as far as an address tells. */
const SECRET = /(?:^|[_-])(?:token|key|apikey|secret|sig|signature|password|pwd|auth|code|otp|session|sid|invite|confirm|confirmation|verify|verification|unsubscribe|reset|magic|activate|accept|approve|logout)(?:$|[._-])/i;
export function mayPreview(href: string, baseUrl?: string): boolean {
  let u: URL;
  try {
    u = new URL(href);
  } catch {
    return false;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.href.length > 1500 || readPull(href)) return false;
  if (baseUrl && URL.canParse(baseUrl) && new URL(baseUrl).host === u.host) return false;
  return ![...u.searchParams.keys(), ...u.pathname.split("/")].some((x) => SECRET.test(x.replace(/([a-z])([A-Z])/g, "$1-$2")));
}

const plain = (html: string, max: number): string => {
  const text = convert(html, { wordwrap: false, limits: { maxInputLength: 5000 } }).replace(/\s+/g, " ").trim();
  return text.length > max ? `${[...text].slice(0, max - 1).join("").trimEnd()}…` : text;
};
/** What a page's head says it is. Null without a title. */
export function readHead(html: string, host: string): Omit<LinkPreview, "url"> | null {
  const said = new Map<string, string>();
  // Never past the next "<", so that a page made to be slow to read isn't.
  for (const [tag] of html.matchAll(/<meta\s[^<>]{0,4000}>/gi)) {
    const get = (name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
    const [n, c] = [get("property") ?? get("name"), get("content")];
    const name = (n?.[1] ?? n?.[2])?.trim().toLowerCase();
    if (name && c && !said.has(name)) said.set(name, c[1] ?? c[2] ?? "");
  }
  const title = plain(said.get("og:title") || said.get("twitter:title") || (/<title(?:\s[^<>]{0,200})?>([^<]{1,2000})/i.exec(html)?.[1] ?? ""), 200);
  if (!title) return null;
  return { title, description: plain(said.get("og:description") || said.get("description") || said.get("twitter:description") || "", 300), site: plain(said.get("og:site_name") ?? "", 80) || host.replace(/^www\./, "") };
}

/** The start of a page as text, wherever it has moved to. Null if it isn't one, or can't be had. */
export async function readPage(url: string, { rules = {}, resolve, baseUrl }: PreviewDeps = {}, timeoutMs = TIMEOUT_MS): Promise<{ html: string; host: string } | null> {
  const until = Date.now() + timeoutMs;
  let next = url;
  for (let i = 0; i <= REDIRECTS; i++) {
    // Where it has moved to may be a link that's left alone too.
    if (!mayPreview(next, baseUrl)) return null;
    const got = await once(next, rules, resolve, until - Date.now()).catch(() => null);
    if (!got || "html" in got) return got;
    next = got.to;
  }
  return null;
}
async function once(url: string, rules: TargetRules, resolve: Resolve | undefined, ms: number): Promise<{ html: string; host: string } | { to: string } | null> {
  const target = checkTarget(url, rules);
  return new Promise((done, fail) => {
    const send = target.protocol === "https:" ? httpsRequest : httpRequest;
    const req = send(target, { agent: false, lookup: guardedLookup(target, rules, resolve), headers: { accept: "text/html", "accept-encoding": "identity", "user-agent": "Docket-Link-Preview" } }, (res) => {
      const finish = (x: Parameters<typeof done>[0]) => {
        clearTimeout(timer);
        done(x);
        res.destroy();
      };
      res.on("error", fail);
      const status = res.statusCode!;
      if (status >= 300 && status < 400 && res.headers.location) return finish(URL.canParse(res.headers.location, target) ? { to: new URL(res.headers.location, target).href } : null);
      const type = res.headers["content-type"] ?? "";
      if (status !== 200 || !/^(?:text\/html|application\/xhtml\+xml)\b/i.test(type)) return finish(null);
      const parts: Buffer[] = [];
      let size = 0;
      const all = () => {
        const bytes = Buffer.concat(parts).subarray(0, READ);
        const named = /charset=["']?([\w-]{1,40})/i.exec(type)?.[1] ?? /<meta[^<>]{0,200}charset=["']?([\w-]{1,40})/i.exec(bytes.subarray(0, 2048).toString("latin1"))?.[1];
        let html: string;
        try {
          html = new TextDecoder(named ?? "utf-8").decode(bytes);
        } catch {
          html = bytes.toString("utf8");
        }
        finish({ html, host: target.hostname });
      };
      res.on("data", (b: Buffer) => {
        parts.push(b);
        if ((size += b.length) >= READ) all();
      });
      res.on("end", all);
    });
    // From start to finish, however slowly it trickles.
    const timer = setTimeout(() => req.destroy(new Error("Too slow.")), Math.max(1, ms));
    req.on("error", (e) => {
      clearTimeout(timer);
      fail(e);
    });
    req.end();
  });
}

export function createPreviews(core: Core, chat: Pick<Chat, "mustSee" | "audience">, deps: PreviewDeps | undefined) {
  const { db } = core;
  return {
    /** Nothing a guest wrote becomes a link. What's known of the links in some messages, by message, and those that haven't been asked about yet. */
    async of(session: Session | null, said: { id: string; body: string; guestName: string | null; previews: boolean; deletedAt: Date | null }[]): Promise<{ shown: Map<string, LinkPreview[]>; missing: string[] }> {
      const s = core.allow(session, "viewer");
      const links = new Map(deps ? said.filter((m) => m.previews && !m.deletedAt && !m.guestName).map((m) => [m.id, findLinks(m.body).filter((l) => mayPreview(l, deps.baseUrl)).slice(0, PER_MESSAGE)]) : []);
      const urls = [...new Set([...links.values()].flat())];
      if (!urls.length) return { shown: new Map(), missing: [] };
      const rows = new Map((await db.select().from(linkPreviews).where(and(eq(linkPreviews.workspaceId, s.workspaceId), inArray(linkPreviews.url, urls)))).map((r) => [r.url, r]));
      const stale = (at: Date, found: boolean) => at.getTime() < Date.now() - (found ? KEPT : DAY);
      return {
        shown: new Map([...links].map(([id, list]) => [id, list.flatMap((url) => ((r) => (r?.title ? [{ url, title: r.title, description: r.description, site: r.site }] : []))(rows.get(url)))])),
        missing: urls.filter((u) => ((r) => !r || stale(r.fetchedAt, r.title !== null))(rows.get(u))),
      };
    },

    /** Asks those pages what they are, and tells the channels they were linked in. Each is asked once, however many people look. */
    async fetch(session: Session | null, channelId: string, asked: string[]): Promise<void> {
      const s = core.allow(session, "viewer");
      const c = await chat.mustSee(db, s, channelId);
      const now = new Date();
      const found = await Promise.all(
        // The newest are asked about first. The rest follow when the page is next shown.
        asked.filter((u) => deps && mayPreview(u, deps.baseUrl)).slice(-AT_ONCE).map(async (url) => {
          const [mine] = await db
            .insert(linkPreviews)
            .values({ workspaceId: s.workspaceId, url, fetchedAt: now })
            .onConflictDoUpdate({ target: [linkPreviews.workspaceId, linkPreviews.url], set: { fetchedAt: now }, setWhere: lt(linkPreviews.fetchedAt, new Date(now.getTime() - DAY)) })
            .returning();
          if (!mine) return null;
          const page = await readPage(url, deps);
          const head = page && readHead(page.html, page.host);
          // One that can't be had just now keeps what it said before.
          if (!head) return null;
          await db.update(linkPreviews).set(head).where(and(eq(linkPreviews.workspaceId, s.workspaceId), eq(linkPreviews.url, url)));
          return url;
        }),
      );
      const urls = found.filter((u) => u !== null);
      if (!urls.length) return;
      // Others may be looking at the same link in other channels. Each channel only hears that something changed in it.
      const said = and(eq(messages.workspaceId, s.workspaceId), gt(messages.createdAt, new Date(now.getTime() - DAY)), isNull(messages.deletedAt), sql`(${sql.join(urls.map((u) => sql`position(${u} in ${messages.body}) > 0`), sql` or `)})`);
      const where = await db.select().from(channels).where(inArray(channels.id, db.select({ id: messages.channelId }).from(messages).where(said)));
      for (const x of where.some((w) => w.id === c.id) ? where : [c, ...where]) await core.emit(db, s, "chat", x.id, await chat.audience(db, x));
    },
  };
}
