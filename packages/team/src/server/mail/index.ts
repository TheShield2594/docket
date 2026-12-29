/**
 * Mail: shared mailboxes a team works from together, and personal ones only
 * their owner sees. Incoming mail is kept as plain text, so opening a message
 * never loads anything from its sender. Outgoing mail goes through an outbox
 * and is tried again if the server can't be reached.
 *
 * A mailbox can be kept in step with its account. Reading, flagging, archiving and
 * deleting here is then kept until it's done there, and what's done there is done here.
 * Only what changes counts, on either side: things that differed before stay different.
 */
import type { Session } from "@platform/auth";
import { newId } from "@platform/core";
import { cleanFileName, sniffType, type Storage } from "@platform/storage";
import { and, asc, count, desc, eq, exists, gte, ilike, inArray, isNotNull, isNull, lt, lte, ne, or, sql, type SQL } from "drizzle-orm";
import { convert } from "html-to-text";
import { simpleParser, type AddressObject, type ParsedMail } from "mailparser";
import MailComposer from "nodemailer/lib/mail-composer";
import { LIMITS, type EntityRef } from "../../model";
import { EMAIL } from "../contacts";
import { containing, like, optional, required, TeamError, type Core, type Tx } from "../core";
import { type AccountChangeKind, channelMembers, mailAttachments, mailboxes, mailCopies, mailDrafts, mailFolders, mailLabels, mailMessages, mailOriginals, mailRules, mailSearches, mailSnippets, mailThreadLabels, mailThreads, notifications, peopleText, senderText, type MailAddress, type MailAttachmentRow, type MailboxConfig, type MailboxRow, type MailDraftRow, type MailLabelRow, type MailMessageRow, type MailRuleRow, type MailSearchRow, type MailSnippetRow, type MailThreadRow, type OAuthProviderId, shares } from "../db/schema";
import { escapeHtml, hasFormatting, renderMailBody } from "../../mail-compose";
import { followUpAfterReply, followUpError, isFollowUpDue } from "../../mail-followup";
import { sendAtError } from "../../mail-schedule";
import { outcomeOf, ruleError, type MailRuleParts, type Outcome } from "../../mail-rules";
import { parseMailSearch, type MailSearch } from "../../mail-search";
import { snoozeUntil } from "../../snooze";
import { dayOf, fromLocal, validZone } from "../../time";
import type { Comments, HistoryItem } from "../comments";
import { cleanHtml, MAX_ORIGINAL, traitsOf, type ShowOptions } from "./html";
import { createOAuth, SignedOut, type OAuthOptions, type Tokens } from "./oauth";
import type { SecretBox } from "./secret";
import { MailProblem, type AccountChange, type FetchedMail, type FolderNews, type FolderState, type FolderWatcher, type Place, type MailAuth, type MailTransport } from "./transport";

export { originalCsp } from "./html";
export { oauthFromEnv, type OAuthOptions } from "./oauth";
export { createSecretBox, type SecretBox } from "./secret";
export { createMailTransport, MailProblem, type AccountChange, type FolderCopy, type FolderNews, type FolderState, type FolderWatcher, type MailAuth, type MailTransport } from "./transport";

/** A mailbox without its password or server details. */
export type MailboxView = Pick<MailboxRow, "id" | "name" | "address" | "ownerId" | "transport" | "lastSyncAt" | "lastError" | "writesBack" | "signature"> & {
  unread: number;
  /** Where it's signed in, if not with a password. */
  provider: OAuthProviderId | null;
  /** The provider has withdrawn access, so it has to be connected again. */
  signedOut: boolean;
  /** Changes that couldn't be made in the account, and why the last one couldn't. */
  stuck: { count: number; error: string } | null;
};
export type MailView = "inbox" | "mine" | "flagged" | "snoozed" | "followups" | "sent" | "scheduled" | "archive" | "trash" | "all";
/** Something done to several conversations at once. */
export const FILINGS = ["archive", "inbox", "trash", "restore", "flag", "unflag", "read", "unread"] as const;
export type Filing = (typeof FILINGS)[number];
/** What came of that: how many it changed, and which it couldn't be done to, with the first reason. */
export interface Several {
  done: number;
  left: string[];
  why: string | null;
}
/** Labels someone can use: their own, and the workspace's for shared mailboxes. */
export type MailLabel = Pick<MailLabelRow, "id" | "name"> & { shared: boolean };

export interface ThreadListItem extends MailThreadRow {
  /** From a personal mailbox, and shared in a conversation. */
  isShared: boolean;
  people: string[];
  count: number;
  assigneeName: string | null;
  labels: MailLabel[];
  /** Its follow-up reminder has come due and it needs an answer. */
  needsFollowUp: boolean;
}
/** A reusable template kept for composing mail. */
export type MailSnippet = Pick<MailSnippetRow, "id" | "ownerId" | "shared" | "title" | "shortcut" | "subject" | "body" | "updatedAt">;
/** An outgoing message waiting for its scheduled time. */
export interface ScheduledMail extends MailMessageRow {
  mailboxName: string;
  authorName: string | null;
}
/** A rule, as the people it concerns see it. */
export interface MailRuleView extends MailRuleRow {
  /** Null for all of its owner's own mailboxes. */
  mailboxName: string | null;
  ownerName: string;
  /** It was made by someone who can't use the mailbox any more, so it does nothing. */
  stopped: boolean;
}
export type MailRuleInput = Partial<MailRuleParts> & { mailboxId: string | null; tz?: string | undefined };
/** How a conversation was, to put it back that way. */
export type MailState = Pick<MailThreadRow, "id" | "unread" | "flagged" | "archivedAt" | "trashedAt" | "snoozedUntil" | "snoozedBy" | "mutedAt" | "lastAt"> & {
  /** How many messages had come in. */
  came: number;
};
export interface ThreadQuery {
  mailboxId?: string | undefined;
  view?: MailView | undefined;
  labelId?: string | undefined;
  /** Words, and operators such as `from:` (see `mail-search`). */
  q?: string | undefined;
  /** Where the person is, for what a day means in a search. */
  tz?: string | undefined;
}
export interface ThreadMessage extends MailMessageRow {
  /** Set when it can also be shown as its sender laid it out. */
  original: { rich: boolean; remote: boolean } | null;
  attachments: MailAttachmentRow[];
  authorName: string | null;
}
export interface MailboxInput {
  name: string;
  address: string;
  shared: boolean;
  /** Leave out for a mailbox that only works inside this platform. */
  server?: (MailboxConfig & { password: string }) | undefined;
}
/** Connecting an account at its provider: a new mailbox, or one that's here already. */
export type SignInInput = { provider: string; name: string; shared: boolean } | { mailboxId: string };
/** What's kept, sealed, in the person's browser while they're at the provider. */
interface Ticket {
  provider: OAuthProviderId;
  state: string;
  verifier: string;
  userId: string;
  workspaceId: string;
  expires: number;
  mailboxId?: string | undefined;
  name?: string | undefined;
  shared?: boolean | undefined;
}
export interface ComposeInput {
  mailboxId: string;
  to: string;
  cc?: string | undefined;
  bcc?: string | undefined;
  subject: string;
  text: string;
  /** Replying within this thread. */
  threadId?: string | undefined;
  /** Files added with `attach`. */
  attachments?: string[] | undefined;
  /** The draft it was written in, which goes once it's in the outbox. */
  draft?: DraftKey | undefined;
  /** Keep it queued until this time instead of sending it now. */
  sendAt?: Date | undefined;
  /** Surface the conversation again then if nobody has answered. */
  remindIfNoReplyAt?: Date | undefined;
}
/** A draft, as an open form knows it. The form makes the ID and each `rev`. */
export interface DraftKey {
  id: string;
  /** What this form saves with next: a new one after each save. */
  rev: string;
  /** What the draft had when this form opened it or last saved it. */
  seen?: string | undefined;
}
export interface DraftView extends MailDraftRow {
  attachments: Pick<MailAttachmentRow, "id" | "name" | "size">[];
}
export interface DraftListItem extends MailDraftRow {
  mailboxName: string;
}
interface Incoming {
  messageId: string;
  references: string[];
  from: MailAddress;
  to: MailAddress[];
  cc: MailAddress[];
  /** Only in someone's own copy of what they sent. */
  bcc?: MailAddress[];
  replyTo: MailAddress[];
  subject: string;
  text: string;
  html?: string | undefined;
  sentAt: Date;
  attachments: { name: string; mimeType: string; content: Uint8Array; contentId?: string | undefined }[];
}
/** A message for the outbox. */
interface Outgoing {
  to: MailAddress[];
  cc?: MailAddress[] | undefined;
  bcc?: MailAddress[] | undefined;
  subject: string;
  text: string;
  /** Carries on this thread, which must be in the same mailbox. */
  threadId?: string | null | undefined;
  calendar?: MailMessageRow["calendar"] | undefined;
  /** Uploads of this person's to send with it. */
  attachments?: string[] | undefined;
  /** The draft it was written in. */
  draft?: DraftKey | undefined;
  /** Keep it queued until this time instead of sending it now. */
  sendAt?: Date | undefined;
  /** Surface the conversation again then if nobody has answered. Null clears it. */
  remindIfNoReplyAt?: Date | null | undefined;
}
/** How a message that didn't come from the inbox is in the account. */
interface Found {
  sent: boolean;
  seen: boolean;
  flagged: boolean;
}
/** Told about calendar files that arrive. True if it was an answer to an invitation, and is dealt with. */
export type AnswerHandler = (tx: Tx, box: MailboxRow, from: string, file: string, sentAt: Date) => Promise<boolean>;

const PORTS = { imap: [143, 993], smtp: [25, 465, 587, 2525] };
const MAX_ATTEMPTS = 6;
/** About a day of trying, as the waits grow to an hour. */
const MAX_CHANGE_TRIES = 30;
/** Conversations changed over one connection. */
const CHANGES_AT_ONCE = 20;
/** How far back mail from other folders is brought in, before the mailbox was added. A day more than the inbox's. */
const FOLLOWED_MS = 31 * 86_400_000;
/** Messages from other folders brought in with one check. */
const FOLLOWED_AT_ONCE = 300;
/** Two servers' clocks can differ this much. */
const CLOCKS_MS = 2_000;
/** Conversations listed at once. */
const THREADS = 200;
const MAX_MATCHES = 500;
/** Conversations marked read in one go. */
const MAX_MARKED = 2_000;
const MAX_HTML = 2_000_000;
/** The longest message that can be written here. */
const MAX_WRITTEN = 250_000;
/** How much of a message is quoted when it's forwarded, which leaves room to write something above it. */
const MAX_FORWARDED = 200_000;
const TOO_LARGE = "This message is too large to show here. Open it in your mail account.";
const UNREADABLE = "This message couldn't be read here. Open it in your mail account.";
const DRAFT_KEY = /^[a-z0-9_]{8,64}$/;
/** Images shown inside one message, together. */
const MAX_INLINE = 10_000_000;
/** Conversations something can be done to at once: as many as are listed. */
const MAX_AT_ONCE = THREADS;
/** An upload that isn't sent or on a draft within this long is removed. */
const UNSENT_MS = 24 * 3_600_000;
/** How long someone has to sign in at the provider. */
export const SIGN_IN_MINUTES = 15;
/** An access token this close to its end is replaced before use. */
const FRESH_MS = 5 * 60_000;
const isCalendar = (a: { name: string; mimeType: string }) => /^(text\/calendar|application\/ics)/i.test(a.mimeType) || /\.ics$/i.test(a.name);
/** Without what PostgreSQL can't store: NUL, and halves of characters. */
const noNul = (s: string) => s.replaceAll("\0", "").replace(/\p{Surrogate}/gu, "\ufffd");
/** A message PostgreSQL refuses because of what's in it (class 22) or how long part of it is (54), not because of a passing problem. */
const unstorable = (e: unknown): boolean => /^(22|54)/.test(String((e as { code?: string })?.code ?? (e as { cause?: { code?: string } })?.cause?.code ?? ""));
/** Longer ones than a mail header line may be can't be told apart safely, or indexed. */
const usableId = (id: string | undefined) => (id && id.length <= 998 ? noNul(id) : "");
/** Mailboxes checked at once by the worker, so a slow one doesn't hold up the rest. */
const AT_ONCE = 5;
const MAX_WAIT = 60 * 60_000;
/** While a mailbox is being checked nobody else checks it, for this long after its last message. */
const HOLD_MS = 5 * 60_000;

/** Splits "Ada <ada@x.org>, bob@y.org". Throws on anything that isn't an address. */
export function parseAddresses(input: string, what: string): MailAddress[] {
  const parts = input.match(/(?:"[^"]*"|[^,;"])+/g)?.map((p) => p.trim()).filter(Boolean) ?? [];
  if (parts.length > 100) throw new TeamError("invalid", `${what} has too many addresses (100 at most).`);
  return parts.map((p) => {
    const m = /^(.*?)\s*<([^<>]+)>$/.exec(p);
    const address = (m ? m[2]! : p).trim().toLowerCase();
    if (!EMAIL.test(address)) throw new TeamError("invalid", `${what}: "${p.slice(0, 80)}" isn't an email address.`);
    return { name: (m?.[1] ?? "").replace(/^"|"$/g, "").replace(/[\r\n]+/g, " ").trim(), address };
  });
}

/**
 * Who an answer to this message goes to: where its sender asked for answers, or
 * else the sender. A request to send them back to `own`, or to something that
 * isn't an address, is passed over.
 */
export function answerTo(m: Pick<MailMessageRow, "from" | "replyTo">, own: string): MailAddress[] {
  const asked = [...new Map(m.replyTo.filter((a) => EMAIL.test(a.address) && a.address !== own).map((a) => [a.address, a])).values()];
  return asked.length ? asked : [m.from];
}

const flat = (a: AddressObject | AddressObject[] | undefined): MailAddress[] =>
  [a ?? []].flat().flatMap((o) => o.value.flatMap((v) => [v, ...(v.group ?? [])])).filter((v) => v.address).map((v) => ({ name: noNul(v.name), address: noNul(v.address!).toLowerCase() }));

/** Without the earlier messages a mail program quotes at the end. */
const ownWords = (text: string) => text.split(/^(?:On .{4,200} wrote:|-{2,} ?Original Message ?-{2,})\s*$/m)[0]!.replace(/^>.*$/gm, "").replace(/\n{3,}/g, "\n\n").trim();

/** The parser skips HTML that comes with an attachment but no plain text, so convert that here. */
function textOf(p: ParsedMail): string {
  if (p.text?.trim() || !p.html) return p.text ?? "";
  return convert(p.html.slice(0, MAX_HTML), { wordwrap: false, limits: { maxDepth: 200 }, selectors: [{ selector: "img", format: "skip" }] });
}

function fromParsed(p: ParsedMail, m: FetchedMail): Incoming {
  const refs = [p.references ?? []].flat();
  if (p.inReplyTo && !refs.includes(p.inReplyTo)) refs.push(p.inReplyTo);
  return {
    messageId: usableId(p.messageId) || `<uid-${m.uid}-${m.envelope.date.getTime()}@unknown>`,
    references: refs.map(noNul).slice(-50),
    from: flat(p.from)[0] ?? { name: "", address: m.envelope.from || "unknown" },
    to: flat(p.to),
    cc: flat(p.cc),
    bcc: flat(p.bcc),
    replyTo: flat(p.replyTo).slice(0, 20),
    subject: noNul(p.subject ?? ""),
    text: noNul(textOf(p)).slice(0, LIMITS.note),
    html: p.html && p.html.length <= MAX_ORIGINAL ? noNul(p.html) : undefined,
    // The Date header is the sender's word. Never sort a message into the future because of it.
    sentAt: p.date && p.date < m.envelope.date ? p.date : m.envelope.date,
    attachments: p.attachments.map((a) => ({ name: noNul(a.filename ?? "attachment").slice(0, 200), mimeType: noNul(a.contentType), content: a.content, contentId: a.cid ? noNul(a.cid).slice(0, 500) : undefined })),
  };
}

interface There {
  place: MailMessageRow["therePlace"];
  seen: boolean | null;
  flagged: boolean | null;
}
/**
 * What to change about a conversation here, given how its received messages, oldest first,
 * were in the account and how they are now. Null now means it isn't in any folder we look at.
 */
export function stepsOf(t: Pick<MailThreadRow, "unread" | "flagged" | "archivedAt" | "trashedAt">, messages: { before: There; now: { place: Place; seen: boolean; flagged: boolean } | null }[]): Partial<MailThreadRow> {
  const set: Partial<MailThreadRow> = {};
  const each = messages.map(({ before: b, now }) => {
    // Never seen there before: it came in here as new mail in the inbox does.
    const before = b.place ? b : { place: "inbox" as const, seen: false, flagged: false };
    return { before, now, moved: now ? now.place !== before.place : b.place === "inbox" };
  });
  const newest = each.at(-1);
  if (each.some((m) => m.before.seen === true && m.now?.seen === false)) set.unread = true;
  else if (newest?.before.seen === false && newest.now?.seen) set.unread = false;
  if (each.some((m) => m.before.flagged === false && m.now?.flagged)) set.flagged = true;
  else if (each.some((m) => m.before.flagged === true && m.now?.flagged === false) && !each.some((m) => m.now?.flagged)) set.flagged = false;
  // Leaving the archive or trash for nowhere is what emptying them does. Nothing happens here then.
  const moved = each.filter((m) => m.moved);
  if (moved.some((m) => m.now?.place === "inbox")) Object.assign(set, { archivedAt: null, trashedAt: null });
  else if (moved.length && !each.some((m) => m.now?.place === "inbox")) {
    const trashed = moved.every((m) => m.now) && each.every((m) => !m.now || m.now.place === "trash");
    Object.assign(set, trashed ? { trashedAt: t.trashedAt ?? new Date() } : { archivedAt: t.archivedAt ?? new Date(), trashedAt: null });
  }
  return Object.fromEntries(Object.entries(set).filter(([k, v]) => t[k as keyof typeof t] !== v));
}

export interface MailDeps {
  storage: Storage;
  secrets: SecretBox;
  transport: MailTransport;
  /** Providers people can sign in to. None are offered without this. */
  oauth?: OAuthOptions | undefined;
  /** Allows any port, for tests. */
  anyPort?: boolean;
}

export function createMail(core: Core, { storage, secrets, transport, oauth: oauthOptions, anyPort = false }: MailDeps, comments: Comments) {
  const { db } = core;
  const oauth = createOAuth(oauthOptions ?? { redirectUri: "", clients: {} });
  const notFound = () => new TeamError("not_found", "That mail doesn't exist, or it's in a mailbox you can't see.");
  const canSeeBox = (s: Session) => and(eq(mailboxes.workspaceId, s.workspaceId), or(isNull(mailboxes.ownerId), eq(mailboxes.ownerId, s.user.id)));
  /** Conversations in those mailboxes, and any shared with this person from someone else's. */
  const canRead = (s: Session) => and(eq(mailThreads.workspaceId, s.workspaceId), or(canSeeBox(s), core.sharedWith(s, "thread", mailThreads.id)));
  const audience = (b: MailboxRow) => (b.ownerId ? [b.ownerId] : undefined);
  const readers = async (tx: Tx, b: MailboxRow, threadId: string) => (b.ownerId ? [b.ownerId, ...(await core.shareAudience(tx, "thread", threadId))] : undefined);
  const find = (tx: Tx) => tx.select({ t: mailThreads, b: mailboxes }).from(mailThreads).innerJoin(mailboxes, eq(mailboxes.id, mailThreads.mailboxId));
  const ref = ({ t, b }: { t: MailThreadRow; b: MailboxRow }): EntityRef => ({ kind: "thread", id: t.id, title: t.subject, detail: b.name, isPrivate: b.ownerId !== null, href: `/mail/${t.id}` });
  /**
   * Conversations matching a search, newest first. Subjects and messages are
   * looked through apart, as together no index could be used. Each side has the
   * whole of `where`, so nothing a person may not see is ever fetched.
   */
  async function searchThreads(where: SQL | undefined, q: string, limit: number) {
    const matches = or(ilike(mailMessages.text, like(q)), ilike(senderText(mailMessages.from), like(q)));
    const [bySubject, byMessage] = await Promise.all([
      db.select({ id: mailThreads.id }).from(mailThreads).innerJoin(mailboxes, eq(mailboxes.id, mailThreads.mailboxId)).where(and(where, ilike(mailThreads.subject, like(q)))).orderBy(desc(mailThreads.lastAt)).limit(limit),
      db
        .select({ id: mailMessages.threadId, sentAt: mailMessages.sentAt, lastAt: mailThreads.lastAt })
        .from(mailMessages)
        .innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId))
        .innerJoin(mailboxes, eq(mailboxes.id, mailThreads.mailboxId))
        .where(and(where, matches))
        .orderBy(desc(mailMessages.sentAt))
        .limit(MAX_MATCHES),
    ]);
    let missed: { id: string }[] = [];
    if (byMessage.length === MAX_MATCHES) {
      // There may be more. A conversation we missed only has matches older than these, and only counts if it's newer
      // than the last one we'd show: few have both, and an index finds them. The offset keeps PostgreSQL from reading every match instead.
      const oldest = new Date(byMessage.at(-1)!.sentAt.getTime() + 1);
      const last = [...new Map(byMessage.map((r) => [r.id, r.lastAt])).values()].sort((a, b) => b.getTime() - a.getTime())[limit - 1];
      missed = await db
        .select({ id: mailThreads.id })
        .from(mailThreads)
        .innerJoin(mailboxes, eq(mailboxes.id, mailThreads.mailboxId))
        .where(and(where, last && gte(mailThreads.lastAt, last), exists(db.select({ x: sql`1` }).from(mailMessages).where(and(eq(mailMessages.threadId, mailThreads.id), lte(mailMessages.sentAt, oldest), matches)).offset(sql`0` as never))))
        .orderBy(desc(mailThreads.lastAt))
        .limit(limit);
    }
    const ids = [...new Set([...bySubject, ...byMessage, ...missed].map((r) => r.id))];
    return ids.length ? find(db).where(and(where, inArray(mailThreads.id, ids))).orderBy(desc(mailThreads.lastAt)).limit(limit) : [];
  }

  core.register({
    kind: "thread",
    resolve: async (tx, s, ids) => (await find(tx).where(and(canRead(s), inArray(mailThreads.id, ids)))).map(ref),
    async search(s, q, limit) {
      if (!q) return [];
      // Looked up first: asking about each conversation in turn would keep the search from using its indexes.
      const shared = await db.selectDistinct({ id: shares.entityId }).from(shares).innerJoin(channelMembers, eq(channelMembers.channelId, shares.channelId)).where(and(eq(shares.workspaceId, s.workspaceId), eq(shares.kind, "thread"), eq(channelMembers.userId, s.user.id)));
      const where = shared.length ? or(canSeeBox(s), and(eq(mailboxes.workspaceId, s.workspaceId), inArray(mailThreads.id, shared.map((r) => r.id)))) : canSeeBox(s);
      return (await searchThreads(and(where, isNull(mailThreads.trashedAt)), q, limit)).map(ref);
    },
    async owner(tx, s, id) {
      const [r] = await find(tx).where(and(canRead(s), eq(mailThreads.id, id)));
      return r?.b.ownerId ?? null;
    },
    async read(tx, s, id) {
      const [r] = await find(tx).where(and(canRead(s), eq(mailThreads.id, id)));
      if (!r) return null;
      const all = await tx.select().from(mailMessages).where(eq(mailMessages.threadId, id)).orderBy(asc(mailMessages.sentAt), asc(mailMessages.id));
      const who = (a: MailAddress) => (a.name ? `${a.name} <${a.address}>` : a.address);
      const last = all.filter((m) => m.state === "received").at(-1) ?? all.at(-1);
      return {
        text: [`Subject: ${r.t.subject}`, ...all.map((m) => `From: ${who(m.from)}\nTo: ${m.to.map(who).join(", ")}\nDate: ${m.sentAt.toISOString()}\n\n${m.text}`)].join("\n\n---\n\n"),
        quote: last && { by: who(last.from), text: ownWords(last.text) },
      };
    },
  });

  let onAnswer: AnswerHandler | undefined;

  async function mustSeeBox(tx: Tx, s: Session, id: string): Promise<MailboxRow> {
    const [b] = await tx.select().from(mailboxes).where(and(eq(mailboxes.id, id), canSeeBox(s)));
    if (!b) throw new TeamError("not_found", "That mailbox doesn't exist, or you can't see it.");
    return b;
  }
  async function mustRead(tx: Tx, s: Session, id: string) {
    const [r] = await find(tx).where(and(eq(mailThreads.id, id), canRead(s)));
    if (!r) throw notFound();
    return r;
  }
  /** In a mailbox this person works from, so theirs to answer and file. */
  async function mustSeeThread(tx: Tx, s: Session, id: string) {
    const [r] = await find(tx).where(and(eq(mailThreads.id, id), canSeeBox(s)));
    if (!r) throw notFound();
    return r;
  }

  async function keep(workspaceId: string, f: Incoming["attachments"][number]) {
    const id = newId("att");
    const storageKey = `team/${workspaceId}/${id}`;
    await storage.putObject(storageKey, f.content, { mimeType: f.mimeType, size: f.content.byteLength });
    return { id, name: f.name, mimeType: f.mimeType, size: f.content.byteLength, storageKey, contentId: f.contentId ?? null };
  }

  /** The files going out with a message. Without all of them it isn't the message that was written, so it isn't sent. */
  async function filesOf(messageId: string): Promise<Incoming["attachments"]> {
    const rows = await db.select().from(mailAttachments).where(eq(mailAttachments.messageId, messageId)).orderBy(asc(mailAttachments.createdAt), asc(mailAttachments.id));
    const files: Incoming["attachments"] = [];
    for (const a of rows) {
      const object = await storage.getObject(a.storageKey);
      if (!object) throw new MailProblem(`"${a.name}" is missing from storage, so the message wasn't sent.`, true);
      const parts: Buffer[] = [];
      for await (const part of object.body) parts.push(part as Buffer);
      files.push({ name: a.name, mimeType: a.mimeType, content: Buffer.concat(parts) });
    }
    return files;
  }

  /** Uploads this person made in this workspace. */
  const uploadOf = (s: Session) => and(eq(mailAttachments.uploadedBy, s.user.id), eq(mailAttachments.storageKey, sql`${`team/${s.workspaceId}/`} || ${mailAttachments.id}`));

  const lostFile = () => new TeamError("invalid", "A file you attached isn't there any more. Remove it and attach it again.");

  /** Puts someone's uploads on the message they were for. Those on a draft come only with that draft, as it was last known. */
  async function claim(tx: Tx, s: Session, messageId: string, wanted: string[], draft?: DraftKey): Promise<void> {
    const ids = [...new Set(wanted)];
    if (!ids.length) return;
    if (ids.length > LIMITS.mailAttachments) throw new TeamError("invalid", `Attach ${LIMITS.mailAttachments} files at most.`);
    // Held, so that another window can't save it meanwhile.
    const [mine] = draft ? await tx.select({ id: mailDrafts.id }).from(mailDrafts).where(sameDraft(s, draft)).for("update") : [];
    const elsewhere = await tx.select({ name: mailAttachments.name }).from(mailAttachments).where(and(inArray(mailAttachments.id, ids), uploadOf(s), isNotNull(mailAttachments.draftId), mine ? ne(mailAttachments.draftId, mine.id) : undefined));
    if (elsewhere.length) throw new TeamError("conflict", `"${elsewhere[0]!.name}" is on a newer version of this draft, saved in another window. Send it from there, or remove the file here first.`);
    const got = await tx.update(mailAttachments).set({ messageId, draftId: null }).where(and(inArray(mailAttachments.id, ids), uploadOf(s), isNull(mailAttachments.messageId))).returning({ size: mailAttachments.size });
    if (got.length !== ids.length) throw lostFile();
    if (got.reduce((n, a) => n + a.size, 0) > LIMITS.attachment) throw new TeamError("invalid", `The files are too big to send together. A message can carry ${LIMITS.attachment / 1_000_000} MB.`);
  }

  /** Drafts this person can go on with: their own, in mailboxes they still work from. */
  const ownDrafts = (s: Session) => and(eq(mailDrafts.workspaceId, s.workspaceId), eq(mailDrafts.authorId, s.user.id), canSeeBox(s));
  /** The draft, unless another form has saved it since this one last knew it. */
  const sameDraft = (s: Session, k: DraftKey) => and(eq(mailDrafts.id, k.id), eq(mailDrafts.workspaceId, s.workspaceId), eq(mailDrafts.authorId, s.user.id), inArray(mailDrafts.rev, [k.rev, ...(k.seen ? [k.seen] : [])]));

  /** Removes uploads that no message was sent with. The row is held, so one being sent right now is left alone. */
  async function discard(which: ReturnType<typeof and>): Promise<void> {
    const rows = await db.select({ id: mailAttachments.id }).from(mailAttachments).where(and(isNull(mailAttachments.messageId), which)).limit(1000);
    for (const { id } of rows)
      await db.transaction(async (tx) => {
        const [a] = await tx.select().from(mailAttachments).where(and(eq(mailAttachments.id, id), isNull(mailAttachments.messageId), which)).for("update", { skipLocked: true });
        if (!a) return;
        await storage.deleteObject(a.storageKey);
        await tx.delete(mailAttachments).where(eq(mailAttachments.id, id));
      });
  }

  /** Another check took over the mailbox, or it's gone. */
  class Stopped extends Error {}
  /** The mailbox, while a check holds it: `holds` has every time that check has held it until. */
  const heldBy = (id: string, holds: Date[]) => and(eq(mailboxes.id, id), inArray(mailboxes.heldUntil, holds));

  /** Stops a check that has lost its hold on the mailbox, or whose mailbox isn't kept in step any more. */
  async function mustHold(tx: Tx, id: string, holds: Date[]): Promise<MailboxRow> {
    const [box] = await tx.select().from(mailboxes).where(and(heldBy(id, holds), eq(mailboxes.writesBack, true))).for("update");
    if (!box) throw new Stopped();
    return box;
  }

  /** Whether this copy of a sent message is of one sent from here. Some providers give those another Message-ID. When in doubt it isn't, as twice is better than not at all. */
  async function sentFromHere(tx: Tx, box: MailboxRow, m: Incoming): Promise<boolean> {
    const near = (ms: number) => new Date(m.sentAt.getTime() + ms);
    const people = (to: MailAddress[]) => [...new Set(to.map((a) => a.address))].sort().join();
    const plain = (text: string) => text.replace(/\s+/g, " ").trim();
    // Answers go out with what they answer quoted below.
    const same = (ours: string) => plain(m.text) === plain(ours) || plain(m.text).startsWith(`${plain(ours)} On `);
    const rows = await tx.select({ to: mailMessages.to, cc: mailMessages.cc, text: mailMessages.text }).from(mailMessages).where(and(eq(mailMessages.mailboxId, box.id), isNotNull(mailMessages.authorId), ne(mailMessages.state, "failed"), eq(mailMessages.subject, m.subject), gte(mailMessages.sentAt, near(-10 * 60_000)), lte(mailMessages.sentAt, near(10 * 60_000))));
    return rows.some((r) => people([...r.to, ...r.cc]) === people([...m.to, ...m.cc]) && same(r.text));
  }

  /** The rules for mail in this mailbox, oldest first: only those of people who can use it. */
  async function rulesFor(tx: Tx, box: MailboxRow): Promise<MailRuleRow[]> {
    const rows = await tx
      .select()
      .from(mailRules)
      .where(and(eq(mailRules.workspaceId, box.workspaceId), box.ownerId ? and(eq(mailRules.ownerId, box.ownerId), or(isNull(mailRules.mailboxId), eq(mailRules.mailboxId, box.id))) : eq(mailRules.mailboxId, box.id)))
      .orderBy(asc(mailRules.createdAt), asc(mailRules.id));
    return rows.filter((r) => core.canStill(box.workspaceId, r.ownerId, "editor"));
  }

  /**
   * What rules, and muting, do with a message that just came in. They say where the message goes: a
   * conversation that's in the inbox already stays there, and one with something unread in it stays unread.
   * `prior` is the conversation before the message, unless it began with it.
   */
  async function applyRules(tx: Tx, box: MailboxRow, m: Incoming, thread: MailThreadRow, prior: MailThreadRow | undefined): Promise<{ quiet: boolean; assigneeId: string | null }> {
    const rules = await rulesFor(tx, box);
    if (!rules.length && !prior?.mutedAt) return { quiet: false, assigneeId: null };
    const has = prior && rules.length ? (await tx.select({ id: mailThreadLabels.labelId }).from(mailThreadLabels).where(eq(mailThreadLabels.threadId, thread.id))).map((l) => l.id) : [];
    const o: Outcome = outcomeOf(rules, m, has);
    const muted = !!prior?.mutedAt;
    const waiting = !!prior && !prior.archivedAt && !prior.trashedAt && !prior.snoozedUntil;
    const set: Partial<MailThreadRow> = {};
    const there: AccountChangeKind[] = [];
    if (prior && (o.block || muted)) Object.assign(set, { archivedAt: prior.archivedAt, trashedAt: prior.trashedAt, snoozedUntil: prior.snoozedUntil });
    if (o.block) Object.assign(set, prior ? { unread: prior.unread } : { trashedAt: new Date(), unread: false });
    else {
      if (o.archive && !waiting && !muted) Object.assign(set, { archivedAt: prior?.archivedAt ?? new Date() });
      if (o.snooze && !waiting && !muted) Object.assign(set, { snoozedUntil: snoozeUntil(o.snooze.choice, o.snooze.tz), snoozedBy: box.ownerId });
      if (o.read && !prior?.unread) set.unread = false;
      if (!box.ownerId && o.assigneeId && !thread.assigneeId && core.canStill(box.workspaceId, o.assigneeId, "viewer")) set.assigneeId = o.assigneeId;
    }
    if (Object.keys(set).length) await tx.update(mailThreads).set(set).where(eq(mailThreads.id, thread.id));
    if (o.labels.length) await tx.insert(mailThreadLabels).values(o.labels.map((labelId) => ({ threadId: thread.id, labelId }))).onConflictDoNothing();
    if (set.archivedAt || set.trashedAt) there.push("place");
    if (set.unread === false) there.push("seen");
    await alsoThere(tx, box, thread.id, there);
    if (set.assigneeId && !muted) await core.notify(tx, { workspaceId: box.workspaceId }, set.assigneeId, "assigned", { kind: "thread", id: thread.id }, thread.subject);
    return { quiet: o.block || muted || !!set.archivedAt || !!set.snoozedUntil || set.unread === false, assigneeId: set.assigneeId ?? null };
  }

  /** Stores a message that arrived, or with `found` one from another folder. False if it was already here. Stops if the check that brought it no longer holds the mailbox. */
  async function ingest(box: MailboxRow, m: Incoming, quiet: boolean, cursor?: { uid: number; uidValidity: string; holds: Date[] }, found?: Found & { holds: Date[] }): Promise<boolean> {
    const id = newId("mms");
    // Files first: if saving the message then fails, an unused file is left behind at worst, never a missing one.
    const known = await db.select({ id: mailMessages.id }).from(mailMessages).where(and(eq(mailMessages.mailboxId, box.id), eq(mailMessages.messageId, m.messageId)));
    const files: (typeof mailAttachments.$inferInsert)[] = [];
    const save = async (tx: Tx): Promise<boolean> => {
      // Holding the mailbox's row keeps two syncs from splitting one conversation.
      await tx.select({ id: mailboxes.id }).from(mailboxes).where(eq(mailboxes.id, box.id)).for("update");
      if (cursor) {
        const kept = await tx.update(mailboxes).set({ uidValidity: cursor.uidValidity, lastUid: cursor.uid }).where(heldBy(box.id, cursor.holds)).returning({ id: mailboxes.id });
        if (!kept.length) throw new Stopped();
      }
      if (found) await mustHold(tx, box.id, found.holds);
      const [dup] = await tx.select({ id: mailMessages.id }).from(mailMessages).where(and(eq(mailMessages.mailboxId, box.id), eq(mailMessages.messageId, m.messageId)));
      if (dup || (found?.sent && (await sentFromHere(tx, box, m)))) return false;

      let [parent] = m.references.length ? await tx.select({ threadId: mailMessages.threadId, unread: mailThreads.unread, remindIfNoReplyAt: mailThreads.remindIfNoReplyAt, remindIfNoReplySetAt: mailThreads.remindIfNoReplySetAt }).from(mailMessages).innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId)).where(and(eq(mailMessages.mailboxId, box.id), inArray(mailMessages.messageId, m.references))).limit(1) : [];
      // The answer to it may have come in first.
      if (!parent && found) [parent] = await tx.select({ threadId: mailMessages.threadId, unread: mailThreads.unread, remindIfNoReplyAt: mailThreads.remindIfNoReplyAt, remindIfNoReplySetAt: mailThreads.remindIfNoReplySetAt }).from(mailMessages).innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId)).where(and(eq(mailMessages.mailboxId, box.id), sql`${mailMessages.references} @> ${JSON.stringify([m.messageId])}::jsonb`)).limit(1);
      const snippet = m.text.replace(/\s+/g, " ").trim().slice(0, 200);
      const threadId = parent?.threadId ?? newId("thr");
      const wasUnread = parent?.unread ?? false;
      // Rules are for mail that comes in, not for what was in the account before or was filed there.
      const arrives = !found && !quiet;
      const prior = arrives && parent ? (await tx.select().from(mailThreads).where(eq(mailThreads.id, threadId)).for("update"))[0] : undefined;
      // An answer arriving settles any "remind me if no reply" reminder on the conversation.
      const cleared = followUpAfterReply({ remindIfNoReplyAt: parent?.remindIfNoReplyAt ?? null, remindIfNoReplySetAt: parent?.remindIfNoReplySetAt ?? null }, !found?.sent);
      let thread: MailThreadRow;
      if (parent && found) {
        // Filed or sent elsewhere already, so the conversation stays where it is. Only a snooze ends, with an answer that's new.
        const newer = sql`${mailThreads.lastAt} <= ${m.sentAt.toISOString()}::timestamptz`;
        const [t] = await tx
          .update(mailThreads)
          .set({ snippet: sql`case when ${newer} then ${snippet} else ${mailThreads.snippet} end`, lastAt: sql`greatest(${mailThreads.lastAt}, ${m.sentAt.toISOString()}::timestamptz)`, ...(found.sent
              ? {}
              : {
                  // A flag taken off here, and not in the account yet, stays off.
                  ...(found.flagged ? { flagged: sql`${mailThreads.flagged} OR NOT 'flagged' = ANY(${mailThreads.changes})` } : {}),
                  ...(found.seen ? {} : { unread: sql`${mailThreads.unread} OR (${mailThreads.snoozedUntil} IS NOT NULL AND ${newer})` }),
                  snoozedUntil: sql`case when ${newer} then null else ${mailThreads.snoozedUntil} end`,
                }), ...(cleared ?? {}) })
          .where(eq(mailThreads.id, threadId))
          .returning();
        thread = t!;
      } else if (parent) {
        const [t] = await tx
          .update(mailThreads)
          .set({ snippet, unread: true, archivedAt: null, trashedAt: null, snoozedUntil: null, lastAt: sql`greatest(${mailThreads.lastAt}, ${m.sentAt.toISOString()}::timestamptz)`, ...(cleared ?? {}) })
          .where(eq(mailThreads.id, threadId))
          .returning();
        thread = t!;
      } else {
        const [t] = await tx.insert(mailThreads).values({ id: threadId, workspaceId: box.workspaceId, mailboxId: box.id, subject: m.subject.trim().slice(0, 500) || "(no subject)", snippet, lastAt: m.sentAt, ...(found ? { unread: !found.sent && !found.seen, flagged: !found.sent && found.flagged, archivedAt: found.sent ? null : new Date() } : {}) }).returning();
        thread = t!;
      }
      await tx.insert(mailMessages).values({ id, threadId, mailboxId: box.id, messageId: m.messageId, references: m.references, from: m.from, to: m.to, cc: m.cc, replyTo: m.replyTo, subject: m.subject, text: m.text, sentAt: m.sentAt, state: found?.sent ? "sent" : "received", ...(found?.sent ? { bcc: m.bcc ?? [] } : {}), ...(found && !found.sent ? { therePlace: "archive" as const, thereSeen: found.seen, thereFlagged: found.flagged } : {}) });
      if (m.html) await tx.insert(mailOriginals).values({ messageId: id, html: m.html, ...traitsOf(m.html) });
      if (files.length) await tx.insert(mailAttachments).values(files);
      const out = arrives ? await applyRules(tx, box, m, thread, prior) : null;
      let answered = false;
      if (onAnswer) for (const a of m.attachments) if (isCalendar(a) && !answered) answered = await onAnswer(tx, box, m.from.address.toLowerCase(), noNul(Buffer.from(a.content).toString("utf8")), m.sentAt);
      // The event shows the answer, so the mail about it isn't one more thing to read.
      if (answered && (!parent || !wasUnread)) await tx.update(mailThreads).set({ unread: false }).where(eq(mailThreads.id, threadId));
      if (answered) await core.emit(tx, { workspaceId: box.workspaceId }, "mail", threadId, await readers(tx, box, threadId));
      else if (!quiet) {
        const who = out?.assigneeId ? null : (thread.assigneeId ?? box.ownerId);
        const system = { workspaceId: box.workspaceId };
        if (who && !out?.quiet) await core.notify(tx, system, who, "mail", { kind: "thread", id: threadId }, `${m.from.name || m.from.address}: ${snippet}`);
        await core.emit(tx, system, "mail", threadId, await readers(tx, box, threadId));
      }
      return true;
    };
    let unused = true;
    try {
      if (!known.length) for (const a of m.attachments.filter((x) => x.content.byteLength <= LIMITS.attachment)) files.push({ ...(await keep(box.workspaceId, a)), messageId: id });
      return await db.transaction(async (tx) => {
        const saved = await save(tx);
        // From here on the message may be there, even if we don't hear so.
        unused = !saved;
        return saved;
      });
    } finally {
      if (unused) for (const f of files) await storage.deleteObject(f.storageKey).catch((e: unknown) => console.error("Couldn't tidy up after a message that wasn't saved:", e));
    }
  }

  const sealed = (id: string, t: Tokens) => ({ ...(t.refreshToken ? { secret: secrets.seal(t.refreshToken, id) } : {}), accessSecret: secrets.seal(t.accessToken, `${id}/access`), accessExpiresAt: t.expiresAt });
  const signedOut = (provider: OAuthProviderId) => new MailProblem(`${oauth.nameOf(provider)} no longer allows access to this account. Connect it again to carry on; the mail already here stays.`, true, true);

  /** An access token for the mailbox, renewed when it's about to run out or `not` is the current one. */
  async function accessToken(id: string, not?: string): Promise<string> {
    // The row is held while renewing: two renewals at once could each cancel the other's token.
    const result = await db.transaction(async (tx) => {
      const [box] = await tx.select().from(mailboxes).where(eq(mailboxes.id, id)).for("update");
      if (!box) throw new MailProblem("This mailbox has been removed.", true);
      const provider = box.config!.oauth!;
      if (box.signedOutAt) return signedOut(provider);
      if (box.accessSecret && box.accessExpiresAt && box.accessExpiresAt.getTime() - Date.now() > FRESH_MS) {
        const current = secrets.open(box.accessSecret, `${id}/access`);
        if (current !== not) return current;
      }
      try {
        const t = await oauth.refresh(provider, secrets.open(box.secret!, id));
        await tx.update(mailboxes).set(sealed(id, t)).where(eq(mailboxes.id, id));
        return t.accessToken;
      } catch (e) {
        if (!(e instanceof SignedOut)) throw e;
        const problem = signedOut(provider);
        await tx.update(mailboxes).set({ signedOutAt: new Date(), lastError: problem.message, accessSecret: null, accessExpiresAt: null }).where(eq(mailboxes.id, id));
        return problem;
      }
    });
    if (typeof result !== "string") throw result;
    return result;
  }

  /** Runs `use` signed in to the account. An access token that's refused is renewed once: it may have been withdrawn early. */
  async function signedIn<T>(box: MailboxRow, use: (auth: MailAuth) => Promise<T>): Promise<T> {
    const provider = box.config!.oauth;
    if (!provider) return use({ password: secrets.open(box.secret!, box.id) });
    const first = await accessToken(box.id);
    try {
      return await use({ accessToken: first });
    } catch (e) {
      if (!(e instanceof MailProblem) || !e.refused) throw e;
    }
    const second = await accessToken(box.id, first);
    try {
      return await use({ accessToken: second });
    } catch (e) {
      if (e instanceof MailProblem && e.refused) throw new MailProblem(`${oauth.nameOf(provider)} accepted the sign-in, but its mail server didn't. IMAP or SMTP may be turned off for this account.`, true);
      throw e;
    }
  }

  /** Checks a mailbox that's due, or with `now` one that's waiting after a failure too. One being checked already, or checked since it was `seen`, is left alone. */
  async function receive(seen: Pick<MailboxRow, "id" | "failures" | "lastSyncAt">, now = false): Promise<void> {
    const time = new Date();
    const holds = [new Date(Date.now() + HOLD_MS)];
    const [box] = await db
      .update(mailboxes)
      .set({ heldUntil: holds[0] })
      .where(and(eq(mailboxes.id, seen.id), eq(mailboxes.failures, seen.failures), seen.lastSyncAt ? eq(mailboxes.lastSyncAt, seen.lastSyncAt) : isNull(mailboxes.lastSyncAt), eq(mailboxes.transport, "imap"), isNull(mailboxes.signedOutAt), or(isNull(mailboxes.heldUntil), lte(mailboxes.heldUntil, time)), now ? undefined : or(isNull(mailboxes.nextSyncAt), lte(mailboxes.nextSyncAt, time))))
      .returning();
    if (!box) return;
    // Held for as long as the check goes on: one big message can take a slow server longer than a hold lasts.
    const holding = setInterval(() => {
      const heldUntil = new Date(Date.now() + HOLD_MS);
      holds.push(heldUntil);
      db.update(mailboxes).set({ heldUntil }).where(heldBy(box.id, holds)).catch((e) => console.error(`Couldn't keep hold of ${box.id}:`, e));
    }, HOLD_MS / 5);
    let problem: string | null = null;
    let behind: string | null = null;
    try {
      // The first time brings in a month of old mail: don't notify anyone about it.
      const first = box.lastSyncAt === null;
      const store = async (m: FetchedMail, uidValidity: string, ingest: (m: Incoming) => Promise<boolean>) => {
        const instead = (text: string): Incoming => ({ messageId: usableId(m.envelope.messageId) || `<uid-${m.uid}-${uidValidity}@unknown>`, references: [], from: { name: "", address: noNul(m.envelope.from).slice(0, 320) || "unknown" }, to: [], cc: [], replyTo: [], subject: noNul(m.envelope.subject), text, sentAt: m.envelope.date, attachments: [] });
        if (!m.source) return void (await ingest(instead(TOO_LARGE)));
        // One message that can't be read mustn't keep every later one from arriving.
        const unreadable = (e: unknown) => {
          console.error(`A message in ${box.id} (UID ${m.uid}) couldn't be read:`, e);
          return ingest(instead(UNREADABLE));
        };
        let incoming: Incoming;
        try {
          incoming = fromParsed(await simpleParser(m.source, { maxHtmlLengthToParse: MAX_HTML, keepCidLinks: true }), m);
        } catch (e) {
          return void (await unreadable(e));
        }
        try {
          await ingest(incoming);
        } catch (e) {
          if (!unstorable(e)) throw e;
          await unreadable(e);
        }
      };
      await signedIn(box, (auth) => transport.receive(box.config!, auth, box, (m, uidValidity) => store(m, uidValidity, (x) => ingest(box, x, first, { uid: m.uid, uidValidity, holds }))));
      if (box.writesBack) {
        try {
          await follow(box, holds, store);
        } catch (e) {
          if (e instanceof Stopped || (e instanceof MailProblem && e.permanent)) throw e;
          // New mail did come in, so this is no reason to check less often.
          if (!(e instanceof MailProblem)) console.error(`Keeping ${box.id} in step failed:`, e);
          behind = `New mail is coming in, but changes in the account couldn't be brought in. ${e instanceof MailProblem ? e.message : "It will be tried again."}`;
        }
      }
    } catch (e) {
      if (e instanceof Stopped) return;
      problem = e instanceof MailProblem ? e.message : "Something went wrong while checking this mailbox. It will be tried again.";
      if (!(e instanceof MailProblem)) console.error(`Mail sync failed for ${box.id}:`, e);
    } finally {
      clearInterval(holding);
    }
    const failures = problem ? box.failures + 1 : 0;
    await db
      .update(mailboxes)
      .set({ lastError: problem ?? behind, failures, heldUntil: null, nextSyncAt: problem ? new Date(Date.now() + Math.min(60_000 * 2 ** (failures - 1), MAX_WAIT)) : null, ...(problem ? {} : { lastSyncAt: new Date() }) })
      .where(heldBy(box.id, holds));
    await core.emit(db, box, "mail", undefined, audience(box));
  }

  /** Brings in what has changed in the account: mail in its other folders, and what was read, flagged, moved or deleted there. */
  async function follow(box: MailboxRow, holds: Date[], store: (m: FetchedMail, uidValidity: string, ingest: (m: Incoming) => Promise<boolean>) => Promise<void>): Promise<void> {
    const start = new Date(Date.now() - CLOCKS_MS);
    const since = new Date(box.createdAt.getTime() - FOLLOWED_MS);
    const folders: FolderState[] = await db.select().from(mailFolders).where(eq(mailFolders.mailboxId, box.id));
    const copiesIn = (place: FolderState["place"]) => and(eq(mailCopies.mailboxId, box.id), eq(mailCopies.place, place));
    const watcher: FolderWatcher = {
      since,
      folders,
      known: async (place) => (await db.select({ uid: mailCopies.uid }).from(mailCopies).where(copiesIn(place))).map((c) => c.uid),
      found: (place, news) =>
        db.transaction(async (tx) => {
          await mustHold(tx, box.id, holds);
          await saveNews(tx, box.id, place, news, folders.some((f) => f.place === place));
        }),
      async wanted() {
        const other = (places: FolderState["place"][]) => sql`EXISTS (SELECT 1 FROM ${mailCopies} c WHERE c.mailbox_id = ${box.id} AND c.message_id = ${mailCopies.messageId} AND c.place IN (${sql.join(places.map((p) => sql`${p}`), sql`, `)}))`;
        const rows = await db
          .select({ place: mailCopies.place, uid: mailCopies.uid })
          .from(mailCopies)
          .where(
            and(
              eq(mailCopies.mailboxId, box.id),
              eq(mailCopies.passed, false),
              isNotNull(mailCopies.messageId),
              gte(mailCopies.arrivedAt, since),
              // What's in the inbox comes in as new mail, and what was thrown away there needn't.
              or(eq(mailCopies.place, "sent"), and(eq(mailCopies.place, "archive"), sql`NOT ${other(["inbox", "trash", "sent"])}`)),
              sql`NOT EXISTS (SELECT 1 FROM ${mailMessages} m WHERE m.mailbox_id = ${box.id} AND m.message_id = ${mailCopies.messageId})`,
            ),
          )
          .orderBy(asc(mailCopies.arrivedAt))
          .limit(FOLLOWED_AT_ONCE);
        return (["archive", "sent"] as const).map((place) => ({ place, uids: rows.filter((r) => r.place === place).map((r) => r.uid) }));
      },
      async each(place, m) {
        const [copy] = await db.select().from(mailCopies).where(and(copiesIn(place), eq(mailCopies.uid, m.uid)));
        if (!copy) return;
        await store(m, "", (x) => ingest(box, { ...x, messageId: copy.messageId ?? x.messageId }, true, undefined, { sent: place === "sent" || x.from.address === box.address, seen: copy.seen, flagged: copy.flagged, holds }));
        await db.update(mailCopies).set({ passed: true }).where(and(eq(mailCopies.mailboxId, box.id), eq(mailCopies.messageId, copy.messageId!)));
      },
    };
    await signedIn(box, (auth) => transport.look(box.config!, auth, watcher));
    await catchUp(box, holds, start);
  }

  async function saveNews(tx: Tx, mailboxId: string, place: FolderState["place"], news: FolderNews | null, had: boolean): Promise<void> {
    const folder = and(eq(mailFolders.mailboxId, mailboxId), eq(mailFolders.place, place));
    const copies = and(eq(mailCopies.mailboxId, mailboxId), eq(mailCopies.place, place));
    if (!news || news.fresh) await tx.delete(mailFolders).where(folder);
    if (!news) return;
    const { state } = news;
    if (news.fresh) await tx.insert(mailFolders).values({ mailboxId, ...state });
    else await tx.update(mailFolders).set(state).where(folder);
    // With another folder in its place we can't tell what changed, so how things are now is where we start from.
    if (news.fresh && had) await tx.update(mailboxes).set({ settled: false }).where(eq(mailboxes.id, mailboxId));
    for (let i = 0; i < news.gone.length; i += 1000) await tx.delete(mailCopies).where(and(copies, inArray(mailCopies.uid, news.gone.slice(i, i + 1000))));
    for (let i = 0; i < news.added.length; i += 1000)
      await tx
        .insert(mailCopies)
        .values(news.added.slice(i, i + 1000).map(({ draft, messageId, ...c }) => ({ mailboxId, place, ...c, messageId: usableId(messageId ?? undefined) || null, passed: draft })))
        .onConflictDoNothing();
    for (const seen of [true, false])
      for (const flagged of [true, false]) {
        const uids = news.changed.filter((c) => c.seen === seen && c.flagged === flagged).map((c) => c.uid);
        for (let i = 0; i < uids.length; i += 1000) await tx.update(mailCopies).set({ seen, flagged }).where(and(copies, inArray(mailCopies.uid, uids.slice(i, i + 1000)), or(ne(mailCopies.seen, seen), ne(mailCopies.flagged, flagged))));
      }
  }

  /** How each message is in the account now, as one: Gmail has the same one in several folders. */
  const nowThere = (tx: Tx, mailboxId: string, threadId?: string) =>
    tx
      .select({
        messageId: mailCopies.messageId,
        place: sql<Place>`CASE WHEN bool_or(${mailCopies.place} = 'inbox') THEN 'inbox' WHEN bool_or(${mailCopies.place} = 'archive') THEN 'archive' ELSE 'trash' END`.as("now_place"),
        seen: sql<boolean>`bool_or(${mailCopies.seen})`.as("now_seen"),
        flagged: sql<boolean>`bool_or(${mailCopies.flagged})`.as("now_flagged"),
      })
      .from(mailCopies)
      .where(and(eq(mailCopies.mailboxId, mailboxId), ne(mailCopies.place, "sent"), isNotNull(mailCopies.messageId), threadId ? inArray(mailCopies.messageId, tx.select({ id: mailMessages.messageId }).from(mailMessages).where(eq(mailMessages.threadId, threadId))) : undefined))
      .groupBy(mailCopies.messageId)
      .as("now_there");

  /** Does here what was done in the account since we last looked. */
  async function catchUp(box: MailboxRow, holds: Date[], start: Date): Promise<void> {
    const received = and(eq(mailMessages.mailboxId, box.id), eq(mailMessages.state, "received"));
    const settled = await db.transaction(async (tx) => {
      if ((await mustHold(tx, box.id, holds)).settled) return true;
      // The first time there's nothing to compare with: only remember how things are.
      const now = nowThere(tx, box.id);
      await tx.update(mailMessages).set({ therePlace: "away", thereSeen: null, thereFlagged: null }).where(received);
      await tx.update(mailMessages).set({ therePlace: sql`${now.place}`, thereSeen: sql`${now.seen}`, thereFlagged: sql`${now.flagged}` }).from(now).where(and(received, eq(now.messageId, mailMessages.messageId)));
      await tx.update(mailboxes).set({ settled: true }).where(eq(mailboxes.id, box.id));
      return false;
    });
    if (!settled) return;
    const now = nowThere(db, box.id);
    const differs = or(
      and(isNotNull(now.messageId), sql`(${mailMessages.therePlace}, ${mailMessages.thereSeen}, ${mailMessages.thereFlagged}) IS DISTINCT FROM (${now.place}, ${now.seen}, ${now.flagged})`),
      and(isNull(now.messageId), ne(mailMessages.therePlace, "away")),
    );
    const threads = await db.selectDistinct({ id: mailMessages.threadId }).from(mailMessages).leftJoin(now, eq(now.messageId, mailMessages.messageId)).where(and(received, differs));
    for (const { id } of threads)
      await db.transaction(async (tx) => {
        await mustHold(tx, box.id, holds);
        const [t] = await tx.select().from(mailThreads).where(eq(mailThreads.id, id)).for("update");
        // What was done here comes first. Once it's done there too, we look again.
        if (!t || t.changes.length || (t.changesDoneAt && t.changesDoneAt >= start)) return;
        const there = nowThere(tx, box.id, id);
        const rows = await tx.select({ m: mailMessages, place: there.place, seen: there.seen, flagged: there.flagged }).from(mailMessages).leftJoin(there, eq(there.messageId, mailMessages.messageId)).where(and(received, eq(mailMessages.threadId, id))).orderBy(asc(mailMessages.sentAt), asc(mailMessages.id));
        const set = stepsOf(t, rows.map(({ m, place, seen, flagged }) => ({ before: { place: m.therePlace, seen: m.thereSeen, flagged: m.thereFlagged }, now: place && { place, seen: seen!, flagged: flagged! } })));
        for (const { m, place, seen, flagged } of rows)
          if (place) await tx.update(mailMessages).set({ therePlace: place, thereSeen: seen, thereFlagged: flagged }).where(eq(mailMessages.id, m.id));
          else if (m.therePlace) await tx.update(mailMessages).set({ therePlace: "away" }).where(eq(mailMessages.id, m.id));
        if (!Object.keys(set).length) return;
        await tx.update(mailThreads).set({ ...set, ...(set.archivedAt || set.trashedAt ? { snoozedUntil: null } : {}) }).where(eq(mailThreads.id, id));
        if (set.unread === false && box.ownerId) {
          const read = await tx.update(notifications).set({ readAt: new Date() }).where(and(eq(notifications.workspaceId, box.workspaceId), eq(notifications.userId, box.ownerId), eq(notifications.kind, "thread"), eq(notifications.entityId, id), isNull(notifications.readAt))).returning({ id: notifications.id });
          if (read.length) await core.emit(tx, box, "inbox", undefined, [box.ownerId]);
        }
        await core.emit(tx, box, "mail", id, await readers(tx, box, id));
      });
  }

  /** Notes what's to be changed in the account too, if this mailbox does that. */
  async function alsoThere(tx: Tx, box: MailboxRow, threadId: string | string[], kinds: AccountChangeKind[]): Promise<void> {
    if (!box.writesBack || !kinds.length) return;
    const added = sql.join(kinds.map((k) => sql`${k}`), sql`, `);
    await tx
      .update(mailThreads)
      .set({ changes: sql`ARRAY(SELECT DISTINCT unnest(${mailThreads.changes} || ARRAY[${added}]::text[]))`, changesRev: sql`${mailThreads.changesRev} + 1`, changesAt: new Date(), changesTries: 0, changesError: null })
      .where(inArray(mailThreads.id, [threadId].flat()));
  }

  type Filed = { set: Partial<MailThreadRow>; there: AccountChangeKind[] };
  /** How many messages came into each conversation. Unlike the time of the last, that goes up when an old one arrives late. */
  const cameTo = async (tx: typeof db | Tx, ids: string[]) => new Map((await tx.select({ id: mailMessages.threadId, n: sql<number>`count(*)::int` }).from(mailMessages).where(and(inArray(mailMessages.threadId, ids), eq(mailMessages.state, "received"))).groupBy(mailMessages.threadId)).map((r) => [r.id, r.n]));
  /** Changes a thread this person may file, here and, where that's wanted, in the account. */
  async function file(session: Session | null, id: string, how: (t: MailThreadRow, tx: Tx) => Filed | null | Promise<Filed | null>): Promise<boolean> {
    const s = core.allow(session, "editor");
    return db.transaction(async (tx) => {
      const { b } = await mustSeeThread(tx, s, id);
      // Held, so that two people filing it at once both count.
      const [t] = await tx.select().from(mailThreads).where(eq(mailThreads.id, id)).for("update");
      const what = t && (await how(t, tx));
      if (!what) return false;
      await tx.update(mailThreads).set(what.set).where(eq(mailThreads.id, id));
      await alsoThere(tx, b, id, what.there);
      await core.emit(tx, s, "mail", id, await readers(tx, b, id));
      return true;
    });
  }

  /** Takes some of one mailbox's changes that are due, so nobody else makes them meanwhile. */
  const takeChanges = () =>
    db.transaction(async (tx) => {
      const due = and(lte(mailThreads.changesAt, new Date()), eq(mailboxes.writesBack, true), isNull(mailboxes.signedOutAt));
      const pick = (more: SQL | undefined, n: number) => find(tx).where(and(due, more)).orderBy(asc(mailThreads.changesAt)).limit(n).for("update", { of: mailThreads, skipLocked: true });
      const [first] = await pick(undefined, 1);
      if (!first) return null;
      const rows = await pick(eq(mailThreads.mailboxId, first.b.id), CHANGES_AT_ONCE);
      const threads = await tx.update(mailThreads).set({ changesAt: new Date(Date.now() + 10 * 60_000), changesTries: sql`${mailThreads.changesTries} + 1` }).where(inArray(mailThreads.id, rows.map((r) => r.t.id))).returning();
      return { box: first.b, threads };
    });

  /** What a thread's changes come to in the account, now. Null if nothing in it can be found there. */
  function changeOf(t: MailThreadRow, messageIds: string[]): AccountChange | null {
    const ids = messageIds.filter((id) => !id.endsWith("@unknown>"));
    if (!ids.length) return null;
    const has = (k: AccountChangeKind) => t.changes.includes(k);
    return {
      ids,
      ...(has("seen") ? { seen: !t.unread } : {}),
      ...(has("flagged") ? { flagged: t.flagged } : {}),
      ...(has("place") ? { place: t.trashedAt ? "trash" : t.archivedAt ? "archive" : "inbox", restored: has("restored") } : {}),
    };
  }

  async function sendOne(m: MailMessageRow): Promise<string | null> {
    const [box] = await db.select().from(mailboxes).where(eq(mailboxes.id, m.mailboxId));
    const recipients = [...new Set([...m.to, ...m.cc, ...m.bcc].map((a) => a.address))];
    // Quote what's being answered, for people reading it elsewhere. Here the thread already shows it.
    const [prev] = m.references.length ? await db.select().from(mailMessages).where(and(eq(mailMessages.mailboxId, m.mailboxId), eq(mailMessages.messageId, m.references.at(-1)!))) : [];
    const quote = prev ? `\n\nOn ${prev.sentAt.toUTCString()}, ${prev.from.name || prev.from.address} wrote:\n${prev.text.split("\n").map((l) => `> ${l}`).join("\n")}` : "";
    const rendered = hasFormatting(m.text) ? renderMailBody(m.text) : null;
    const plain = rendered?.text ?? m.text;

    const files = await filesOf(m.id);

    if (box!.transport === "local") {
      const boxes = await db.select().from(mailboxes).where(and(eq(mailboxes.workspaceId, box!.workspaceId), eq(mailboxes.transport, "local"), inArray(mailboxes.address, recipients)));
      const missing = recipients.filter((r) => !boxes.some((b) => b.address === r));
      if (missing.length) throw new MailProblem(`${missing.join(", ")} can't be reached: this mailbox only sends to other mailboxes on this platform.`, true);
      for (const b of boxes) await ingest(b, { messageId: m.messageId, references: m.references, from: m.from, to: m.to, cc: m.cc, replyTo: [], subject: m.subject, text: plain, ...(rendered ? { html: rendered.html } : {}), sentAt: m.sentAt, attachments: files }, false);
      return rendered?.text ?? null;
    }
    // Bcc is left out on purpose: those people are only in the envelope.
    const quoteHtml = rendered && quote ? `<br><br>${escapeHtml(quote.trim()).replace(/\n/g, "<br>")}` : "";
    const raw = await new MailComposer({
      messageId: m.messageId,
      date: m.sentAt,
      from: m.from,
      to: m.to,
      cc: m.cc,
      subject: m.subject,
      text: m.calendar ? plain : plain + quote,
      ...(rendered ? { html: rendered.html + quoteHtml } : {}),
      ...(m.calendar ? { icalEvent: { method: m.calendar.method, filename: "invite.ics", content: m.calendar.ics } } : {}),
      // Without a type we're sure of, it's worked out from the name.
      attachments: files.map((f) => ({ filename: f.name, content: Buffer.from(f.content), ...(f.mimeType === "application/octet-stream" ? {} : { contentType: f.mimeType }) })),
      ...(m.references.length ? { inReplyTo: m.references.at(-1)!, references: m.references } : {}),
      disableFileAccess: true,
      disableUrlAccess: true,
    })
      .compile()
      .build();
    await signedIn(box!, (auth) => transport.send(box!.config!, auth, { from: box!.address, to: recipients }, raw));
    return rendered?.text ?? null;
  }

  async function finish(m: MailMessageRow, set: Partial<MailMessageRow>) {
    await db.update(mailMessages).set(set).where(eq(mailMessages.id, m.id));
    const [box] = await db.select().from(mailboxes).where(eq(mailboxes.id, m.mailboxId));
    if (box) await core.emit(db, box, "mail", m.threadId, await readers(db, box, m.threadId));
  }

  /** Puts a message in the outbox, in a new thread or on the end of one. */
  async function queue(tx: Tx, s: Session, box: MailboxRow, m: Outgoing): Promise<MailMessageRow> {
    const now = new Date();
    if (m.sendAt) {
      const error = sendAtError(m.sendAt, now);
      if (error) throw new TeamError("invalid", error);
    }
    if (m.remindIfNoReplyAt) {
      const error = followUpError(m.remindIfNoReplyAt, now);
      if (error) throw new TeamError("invalid", error);
    }
    const sendAt = m.sendAt ?? null;
    const reminder = m.remindIfNoReplyAt === undefined ? undefined : m.remindIfNoReplyAt ? { remindIfNoReplyAt: m.remindIfNoReplyAt, remindIfNoReplySetAt: now } : { remindIfNoReplyAt: null, remindIfNoReplySetAt: null };
    const snippet = m.text.replace(/\s+/g, " ").trim().slice(0, 200);
    let subject = m.subject;
    let references: string[] = [];
    let threadId = m.threadId;
    if (threadId) {
      const earlier = await tx.select({ id: mailMessages.messageId, state: mailMessages.state }).from(mailMessages).where(eq(mailMessages.threadId, threadId)).orderBy(asc(mailMessages.sentAt));
      const last = earlier.filter((x) => x.state === "received").at(-1) ?? earlier.at(-1);
      references = [...earlier.map((x) => x.id).filter((x) => x !== last?.id).slice(-49), ...(last ? [last.id] : [])];
      const [t] = await tx.update(mailThreads).set({ snippet, lastAt: now, unread: false, ...(reminder ?? {}) }).where(eq(mailThreads.id, threadId)).returning();
      subject ||= /^re:/i.test(t!.subject) ? t!.subject : `Re: ${t!.subject}`;
    } else {
      threadId = newId("thr");
      await tx.insert(mailThreads).values({ id: threadId, workspaceId: s.workspaceId, mailboxId: box.id, subject: subject || "(no subject)", snippet, lastAt: now, unread: false, ...(reminder ?? {}) });
    }
    const id = newId("mms");
    const [row] = await tx
      .insert(mailMessages)
      .values({ id, threadId, mailboxId: box.id, messageId: `<${id.toLowerCase()}@${box.address.split("@")[1]}>`, references, from: { name: box.ownerId ? s.user.name : box.name, address: box.address }, to: m.to, cc: m.cc ?? [], bcc: m.bcc ?? [], subject, text: m.text, sentAt: now, state: "queued", nextAttemptAt: sendAt ?? now, sendAt, authorId: s.user.id, calendar: m.calendar ?? null })
      .returning();
    await claim(tx, s, id, m.attachments ?? [], m.draft);
    await core.emit(tx, s, "mail", threadId, await readers(tx, box, threadId));
    return row!;
  }

  const addressList = (list: MailAddress[]) => list.map((a) => (a.name ? (/[",;]/.test(a.name) ? `"${a.name.replaceAll('"', "")}" <${a.address}>` : `${a.name} <${a.address}>`) : a.address)).join(", ");

  /** A message this person can see, held for a scheduled-send change. */
  async function scheduledMessage(tx: Tx, s: Session, id: string) {
    const [r] = await tx
      .select({ m: mailMessages, t: mailThreads, b: mailboxes })
      .from(mailMessages)
      .innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId))
      .innerJoin(mailboxes, eq(mailboxes.id, mailMessages.mailboxId))
      .where(and(eq(mailMessages.id, id), canSeeBox(s)))
      .for("update", { of: mailMessages });
    if (!r) throw notFound();
    return r;
  }

  const canUseSnippet = (s: Session) => and(eq(mailSnippets.workspaceId, s.workspaceId), or(eq(mailSnippets.shared, true), eq(mailSnippets.ownerId, s.user.id)));
  const asSnippet = (r: MailSnippetRow): MailSnippet => ({ id: r.id, ownerId: r.ownerId, shared: r.shared, title: r.title, shortcut: r.shortcut, subject: r.subject, body: r.body, updatedAt: r.updatedAt });
  function snippetFields(input: { title: string; shortcut?: string | undefined; subject?: string | undefined; body: string }) {
    const title = required(input.title, "The template's name", 120);
    const shortcut = optional(input.shortcut, "The shortcut", 40).replace(/\s+/g, " ");
    const subject = optional(input.subject, "The subject", 500).replace(/[\r\n]+/g, " ");
    const body = noNul(input.body ?? "");
    if (!body.trim()) throw new TeamError("invalid", "A template needs some text.");
    if (body.length > MAX_WRITTEN) throw new TeamError("invalid", `The template is too long (${MAX_WRITTEN.toLocaleString("en-GB")} characters at most).`);
    return { title, shortcut, subject, body };
  }

  const canUse = (s: Session) => and(eq(mailLabels.workspaceId, s.workspaceId), or(isNull(mailLabels.ownerId), eq(mailLabels.ownerId, s.user.id)));
  const asLabel = (l: MailLabelRow): MailLabel => ({ id: l.id, name: l.name, shared: l.ownerId === null });
  const labelName = (name: string) => required(name.replace(/\s+/g, " "), "The label's name", 40);
  async function mustUse(tx: Tx, s: Session, id: string): Promise<MailLabelRow> {
    const [label] = await tx.select().from(mailLabels).where(and(canUse(s), eq(mailLabels.id, id)));
    if (!label) throw notFound();
    return label;
  }
  async function labelsOn(s: Session, threadIds: string[]): Promise<Map<string, MailLabel[]>> {
    const rows = await db.select({ threadId: mailThreadLabels.threadId, label: mailLabels }).from(mailThreadLabels).innerJoin(mailLabels, eq(mailLabels.id, mailThreadLabels.labelId)).where(and(canUse(s), inArray(mailThreadLabels.threadId, threadIds))).orderBy(sql`lower(${mailLabels.name})`);
    const by = new Map<string, MailLabel[]>();
    for (const r of rows) by.set(r.threadId, [...(by.get(r.threadId) ?? []), asLabel(r.label)]);
    return by;
  }

  /** Runs `one` for each conversation, passing over those it can't be done to. If that's all of them, says why. */
  async function forEach(ids: string[], one: (id: string) => Promise<boolean>): Promise<Several> {
    const all = [...new Set(ids)];
    if (!all.length) throw new TeamError("invalid", "Choose some conversations first.");
    if (all.length > MAX_AT_ONCE) throw new TeamError("invalid", `Choose ${MAX_AT_ONCE} conversations at most.`);
    let done = 0;
    const left: string[] = [];
    let failed: TeamError | null = null;
    for (const id of all)
      try {
        if (await one(id)) done++;
      } catch (e) {
        if (!(e instanceof TeamError)) throw e;
        failed ??= e;
        left.push(id);
      }
    if (failed && left.length === all.length) throw failed;
    return { done, left, why: failed?.message ?? null };
  }

  /** Rules someone may see and change: their own for their own mailboxes, and those for shared ones. */
  const ruleFor = (s: Session) => and(eq(mailRules.workspaceId, s.workspaceId), or(and(eq(mailRules.ownerId, s.user.id), isNull(mailRules.mailboxId)), and(isNotNull(mailRules.mailboxId), canSeeBox(s))));

  async function cleanRule(s: Session, input: MailRuleInput) {
    const box = input.mailboxId ? await mustSeeBox(db, s, input.mailboxId) : null;
    const isShared = !!box && !box.ownerId;
    const set = {
      mailboxId: box?.id ?? null,
      from: optional(input.from, "Who it's from", 200),
      subject: optional(input.subject, "The subject", 200),
      labelId: input.labelId || null,
      archive: !!input.archive,
      read: !!input.read,
      addLabelId: input.addLabelId || null,
      assigneeId: core.mustBeMember(s, input.assigneeId || null),
      snooze: input.snooze || null,
      block: !!input.block,
      tz: validZone(input.tz),
    };
    const error = ruleError(set);
    if (error) throw new TeamError("invalid", error);
    if (set.assigneeId && !isShared) throw new TeamError("invalid", "Mail in a personal mailbox can't be assigned: nobody else can see it.");
    for (const id of [set.labelId, set.addLabelId]) if (id && ((await mustUse(db, s, id)).ownerId === null) !== isShared) throw new TeamError("invalid", isShared ? "A shared mailbox uses the team's labels, not your own." : "Your own mailboxes use your labels, not the team's.");
    return set;
  }

  /** What the operators of a search ask for. Those about a message are all about the same one. */
  function matching(q: MailSearch, tz: string | undefined): (SQL | undefined)[] {
    const zone = validZone(tz);
    const about = [
      ...q.from.map((x) => ilike(senderText(mailMessages.from), like(x))),
      ...q.to.map((x) => sql`EXISTS (SELECT 1 FROM jsonb_array_elements(${mailMessages.to} || ${mailMessages.cc}) a WHERE a ->> 'name' ILIKE ${like(x)} OR a ->> 'address' ILIKE ${like(x)})`),
      ...(q.hasAttachment ? [exists(db.select({ x: sql`1` }).from(mailAttachments).where(eq(mailAttachments.messageId, mailMessages.id)))] : []),
      ...(q.after ? [gte(mailMessages.sentAt, fromLocal(`${q.after}T00:00`, zone))] : []),
      ...(q.before ? [lt(mailMessages.sentAt, fromLocal(`${q.before}T00:00`, zone))] : []),
    ];
    return [
      ...q.subject.map((x) => ilike(mailThreads.subject, like(x))),
      q.unread === undefined ? undefined : eq(mailThreads.unread, q.unread),
      about.length ? inArray(mailThreads.id, db.select({ id: mailMessages.threadId }).from(mailMessages).where(and(...about))) : undefined,
    ];
  }

  /** Conversations a list shows. Always only those in mailboxes this person can see. */
  function listed(s: Session, query: ThreadQuery, search: MailSearch, now: Date): SQL | undefined {
    const view = query.view ?? "inbox";
    const has = (state: "in" | "out") => exists(db.select({ x: sql`1` }).from(mailMessages).where(and(eq(mailMessages.threadId, mailThreads.id), state === "in" ? eq(mailMessages.state, "received") : sql`${mailMessages.state} <> 'received'`)));
    const due = and(isNotNull(mailThreads.remindIfNoReplyAt), lte(mailThreads.remindIfNoReplyAt, now));
    const inInbox = or(and(isNull(mailThreads.archivedAt), isNull(mailThreads.snoozedUntil), has("in")), due);
    return and(
      canSeeBox(s),
      ...matching(search, query.tz),
      query.mailboxId ? eq(mailboxes.id, query.mailboxId) : undefined,
      view === "trash" ? isNotNull(mailThreads.trashedAt) : isNull(mailThreads.trashedAt),
      view === "trash" || view === "all"
        ? undefined
        : view === "snoozed"
          ? isNotNull(mailThreads.snoozedUntil)
          : view === "followups"
            ? due
            : view === "flagged"
              ? eq(mailThreads.flagged, true)
              : view === "archive"
                ? isNotNull(mailThreads.archivedAt)
                : view === "sent"
                  ? has("out")
                  : view === "scheduled"
                    ? sql`false`
                    : and(inInbox, view === "mine" ? eq(mailThreads.assigneeId, s.user.id) : undefined),
      query.labelId ? exists(db.select({ x: sql`1` }).from(mailThreadLabels).innerJoin(mailLabels, eq(mailLabels.id, mailThreadLabels.labelId)).where(and(eq(mailThreadLabels.threadId, mailThreads.id), eq(mailLabels.id, query.labelId), canUse(s)))) : undefined,
    );
  }
  const searchOf = (query: ThreadQuery) => parseMailSearch(query.q ?? "", dayOf(new Date(), validZone(query.tz)));

  const service = {
    async mailboxes(session: Session | null): Promise<MailboxView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ b: mailboxes, unread: count(mailThreads.id) })
        .from(mailboxes)
        .leftJoin(mailThreads, and(eq(mailThreads.mailboxId, mailboxes.id), eq(mailThreads.unread, true), isNull(mailThreads.archivedAt), isNull(mailThreads.trashedAt), isNull(mailThreads.snoozedUntil)))
        .where(canSeeBox(s))
        .groupBy(mailboxes.id)
        .orderBy(sql`${mailboxes.ownerId} IS NULL`, asc(mailboxes.name));
      const stuck = rows.length
        ? await db.select({ id: mailThreads.mailboxId, count: count(), error: sql<string>`max(${mailThreads.changesError})` }).from(mailThreads).where(and(isNotNull(mailThreads.changesError), inArray(mailThreads.mailboxId, rows.map((r) => r.b.id)))).groupBy(mailThreads.mailboxId)
        : [];
      const stuckIn = (id: string) => {
        const found = stuck.find((x) => x.id === id);
        return found ? { count: found.count, error: found.error } : null;
      };
      return rows.map(({ b, unread }) => ({ writesBack: b.writesBack, stuck: stuckIn(b.id), id: b.id, name: b.name, address: b.address, ownerId: b.ownerId, transport: b.transport, lastSyncAt: b.lastSyncAt, lastError: b.lastError, signature: b.signature, unread, provider: b.config?.oauth ?? null, signedOut: b.signedOutAt !== null }));
    },

    /** Editors connect their own mail; admins set up shared mailboxes. */
    async addMailbox(session: Session | null, input: MailboxInput): Promise<string> {
      const s = core.allow(session, input.shared ? "admin" : "editor");
      const [address, ...more] = parseAddresses(input.address, "The address");
      if (!address || more.length) throw new TeamError("invalid", "Give one email address.");
      const id = newId("mbx");
      const base = { id, workspaceId: s.workspaceId, name: required(input.name, "The name", 80), address: address.address, ownerId: input.shared ? null : s.user.id, createdBy: s.user.id };
      let connected = {};
      if (input.server) {
        const { password, ...config } = input.server;
        for (const part of ["imap", "smtp"] as const) {
          const what = part === "imap" ? "incoming" : "outgoing";
          if (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i.test(config[part].host)) throw new TeamError("invalid", `Give the ${what} server's name, such as ${part}.example.org.`);
          if (!anyPort && !PORTS[part].includes(config[part].port)) throw new TeamError("invalid", `The ${what} server's port should be one of ${PORTS[part].join(", ")}.`);
        }
        required(config.user, "The user name", 254);
        required(password, "The password", 1000);
        try {
          await transport.verify(config, { password });
        } catch (e) {
          if (e instanceof MailProblem) throw new TeamError("invalid", e.message);
          throw e;
        }
        connected = { config, secret: secrets.seal(password, id) };
      }
      const rows = await db.insert(mailboxes).values({ ...base, transport: input.server ? "imap" : "local", ...connected }).onConflictDoNothing().returning({ id: mailboxes.id });
      if (!rows.length) throw new TeamError("conflict", "That mailbox is already here.");
      await core.emit(db, s, "mail", undefined, input.shared ? undefined : [s.user.id]);
      return id;
    },

    /** Providers whoever runs the server has set up. */
    signInProviders: () => oauth.list(),

    /**
     * Starts connecting an account at its provider. Send the person to `url`,
     * keep `ticket` in their browser, and give it back to `finishSignIn`.
     */
    async startSignIn(session: Session | null, input: SignInInput): Promise<{ url: string; ticket: string }> {
      const s = core.allow(session, "editor");
      let known: Pick<Ticket, "provider" | "mailboxId" | "name" | "shared">;
      let hint: string | undefined;
      if ("mailboxId" in input) {
        const box = await mustSeeBox(db, s, input.mailboxId);
        if (!box.ownerId) core.allow(s, "admin");
        if (!box.config?.oauth) throw new TeamError("invalid", "This mailbox signs in with a password.");
        known = { provider: box.config.oauth, mailboxId: box.id };
        hint = box.address;
      } else {
        if (input.shared) core.allow(s, "admin");
        known = { provider: input.provider as OAuthProviderId, name: required(input.name, "The name", 80), shared: input.shared };
      }
      if (!oauth.list().some((p) => p.id === known.provider)) throw new TeamError("invalid", "Signing in to that kind of account isn't set up on this server.");
      const { url, state, verifier } = oauth.start(known.provider, hint);
      const ticket: Ticket = { ...known, state, verifier, userId: s.user.id, workspaceId: s.workspaceId, expires: Date.now() + SIGN_IN_MINUTES * 60_000 };
      return { url, ticket: secrets.seal(JSON.stringify(ticket), "mail-sign-in") };
    },

    /** Finishes connecting, with what the provider sent the person back with. Returns the mailbox's ID. */
    async finishSignIn(session: Session | null, sealedTicket: string | undefined, back: { state?: string | null; code?: string | null; error?: string | null }): Promise<string> {
      const s = core.allow(session, "editor");
      const again = () => new TeamError("invalid", "That sign-in wasn't started here, or it took too long. Start again.");
      let t: Ticket;
      try {
        t = JSON.parse(secrets.open(sealedTicket ?? "", "mail-sign-in")) as Ticket;
      } catch {
        throw again();
      }
      if (t.userId !== s.user.id || t.workspaceId !== s.workspaceId || t.expires < Date.now() || !back.state || !oauth.sameState(back.state, t.state)) throw again();
      if (back.error || !back.code) throw new TeamError("invalid", "The account wasn't connected: the sign-in was cancelled or refused.");
      if (t.shared) core.allow(s, "admin");

      try {
        const got = await oauth.exchange(t.provider, back.code, t.verifier);
        const [address] = parseAddresses(got.address, "The account's address");
        const config: MailboxConfig = { user: got.address, oauth: t.provider, ...oauth.servers(t.provider) };
        let box: MailboxRow | undefined;
        if (t.mailboxId) {
          box = await mustSeeBox(db, s, t.mailboxId);
          if (!box.ownerId) core.allow(s, "admin");
          if (box.config?.oauth !== t.provider || box.address !== address!.address) throw new TeamError("invalid", `That was ${address!.address}. Sign in as ${box.address} to connect this mailbox again.`);
        }
        try {
          await transport.verify(config, { accessToken: got.accessToken });
        } catch (e) {
          if (e instanceof MailProblem && e.refused) throw new MailProblem(`${oauth.nameOf(t.provider)} accepted the sign-in, but its mail server didn't. IMAP or SMTP may be turned off for this account.`, true);
          throw e;
        }
        const id = box?.id ?? newId("mbx");
        const connected = { config, ...sealed(id, got) };
        if (box) await db.update(mailboxes).set({ ...connected, signedOutAt: null, lastError: null, failures: 0, nextSyncAt: null }).where(eq(mailboxes.id, id));
        else {
          const rows = await db
            .insert(mailboxes)
            .values({ id, workspaceId: s.workspaceId, name: t.name!, address: address!.address, ownerId: t.shared ? null : s.user.id, createdBy: s.user.id, transport: "imap", ...connected })
            .onConflictDoNothing()
            .returning({ id: mailboxes.id });
          if (!rows.length) throw new TeamError("conflict", "That mailbox is already here. If it needs connecting again, use “Connect again” beside it.");
        }
        await core.emit(db, s, "mail", undefined, (box ? box.ownerId === null : t.shared) ? undefined : [s.user.id]);
        return id;
      } catch (e) {
        if (e instanceof SignedOut) throw again();
        if (e instanceof MailProblem) throw new TeamError("invalid", e.message);
        throw e;
      }
    },

    /** Removes a mailbox and its mail from here. The mail account itself isn't touched. */
    async removeMailbox(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const box = await mustSeeBox(db, s, id);
      if (!box.ownerId) core.allow(s, "admin");
      // Files on drafts lose their draft, and are cleared up as uploads that weren't sent.
      const files = await db.select({ key: mailAttachments.storageKey }).from(mailAttachments).innerJoin(mailMessages, eq(mailMessages.id, mailAttachments.messageId)).where(eq(mailMessages.mailboxId, id));
      await db.transaction(async (tx) => {
        const threads = await tx.select({ id: mailThreads.id }).from(mailThreads).where(eq(mailThreads.mailboxId, id));
        await comments.removeEvery(tx, "thread", threads.map((t) => t.id));
        await core.forget(tx, "thread", threads.map((t) => t.id));
        await tx.delete(mailboxes).where(eq(mailboxes.id, id));
        await core.emit(tx, s, "mail", undefined, audience(box));
      });
      for (const f of files) await storage.deleteObject(f.key);
    },

    /**
     * Whether a mailbox is kept in step with its account, both ways. From now on only:
     * what was done before, on either side, isn't made the same.
     */
    async setWritesBack(session: Session | null, id: string, on: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      const box = await mustSeeBox(db, s, id);
      if (!box.ownerId) core.allow(s, "admin");
      if (box.transport !== "imap") throw new TeamError("invalid", "This mailbox has no account outside this platform.");
      if (on) {
        try {
          await signedIn(box, (auth) => transport.change(box.config!, auth, []));
        } catch (e) {
          if (e instanceof MailProblem) throw new TeamError("invalid", e.message);
          throw e;
        }
      }
      await db.transaction(async (tx) => {
        await tx.update(mailboxes).set({ writesBack: on, ...(on === box.writesBack ? {} : { settled: false }) }).where(eq(mailboxes.id, id));
        if (on === box.writesBack) return;
        await tx.delete(mailFolders).where(eq(mailFolders.mailboxId, id));
        await tx.update(mailMessages).set({ therePlace: null, thereSeen: null, thereFlagged: null }).where(and(eq(mailMessages.mailboxId, id), isNotNull(mailMessages.therePlace)));
        if (!on) await tx.update(mailThreads).set({ changes: [], changesAt: null, changesError: null, changesTries: 0, changesRev: sql`${mailThreads.changesRev} + 1` }).where(and(eq(mailThreads.mailboxId, id), or(isNotNull(mailThreads.changesAt), isNotNull(mailThreads.changesError))));
        await core.emit(tx, s, "mail", undefined, audience(box));
      });
    },

    /** Changes that couldn't be made in the account: tries them again, or lets them be. */
    async settleChanges(session: Session | null, mailboxId: string, again: boolean): Promise<void> {
      const s = core.allow(session, "editor");
      const box = await mustSeeBox(db, s, mailboxId);
      await db.update(mailThreads).set({ changesError: null, changesTries: 0, ...(again ? { changesAt: new Date() } : { changes: [], changesAt: null, changesDoneAt: new Date() }) }).where(and(eq(mailThreads.mailboxId, box.id), isNotNull(mailThreads.changesError)));
      await core.emit(db, s, "mail", undefined, audience(box));
    },

    /** Outgoing messages waiting for their scheduled time. */
    async scheduled(session: Session | null, query: { mailboxId?: string | undefined } = {}): Promise<ScheduledMail[]> {
      const s = core.allow(session, "viewer");
      const rows = await db
        .select({ m: mailMessages, mailboxName: mailboxes.name })
        .from(mailMessages)
        .innerJoin(mailboxes, eq(mailboxes.id, mailMessages.mailboxId))
        .where(and(canSeeBox(s), query.mailboxId ? eq(mailboxes.id, query.mailboxId) : undefined, eq(mailMessages.state, "queued"), isNotNull(mailMessages.sendAt)))
        .orderBy(asc(mailMessages.sendAt), asc(mailMessages.id))
        .limit(THREADS);
      return rows.map(({ m, mailboxName }) => ({ ...m, mailboxName, authorName: core.nameOf(s, m.authorId) }));
    },

    /** Moves a scheduled message to another time, before the outbox takes it. */
    async rescheduleScheduled(session: Session | null, messageId: string, sendAt: Date): Promise<boolean> {
      const s = core.allow(session, "editor");
      const error = sendAtError(sendAt);
      if (error) throw new TeamError("invalid", error);
      return db.transaction(async (tx) => {
        const { m, b } = await scheduledMessage(tx, s, messageId);
        if (m.state !== "queued") throw new TeamError("invalid", m.state === "sending" ? "This message is being sent already." : "This message has already gone, so it can't be rescheduled.");
        await tx.update(mailMessages).set({ sendAt, nextAttemptAt: sendAt, error: null }).where(eq(mailMessages.id, m.id));
        await core.emit(tx, s, "mail", m.threadId, await readers(tx, b, m.threadId));
        return true;
      });
    },

    /** Cancels a scheduled message, optionally turning it back into a draft for its author. Returns the draft's ID, if one was made. */
    async cancelScheduled(session: Session | null, messageId: string, keepDraft = false): Promise<string | null> {
      const s = core.allow(session, "editor");
      let draftId: string | null = null;
      let loose: string[] = [];
      await db.transaction(async (tx) => {
        const { m, t, b } = await scheduledMessage(tx, s, messageId);
        if (m.state !== "queued") throw new TeamError("invalid", m.state === "sending" ? "This message is being sent already." : "This message has already gone, so it can't be canceled.");
        const attachments = await tx.select({ id: mailAttachments.id, storageKey: mailAttachments.storageKey }).from(mailAttachments).where(eq(mailAttachments.messageId, m.id));
        const others = await tx.select({ id: mailMessages.id, text: mailMessages.text, sentAt: mailMessages.sentAt }).from(mailMessages).where(and(eq(mailMessages.threadId, m.threadId), ne(mailMessages.id, m.id)));
        if (keepDraft && m.authorId === s.user.id) {
          draftId = newId("mdr").toLowerCase();
          const rev = newId("rev").toLowerCase();
          const [replyDraft] = others.length ? await tx.select({ id: mailDrafts.id }).from(mailDrafts).where(and(eq(mailDrafts.threadId, m.threadId), eq(mailDrafts.authorId, s.user.id))).limit(1) : [];
          await tx.insert(mailDrafts).values({
            id: draftId,
            workspaceId: s.workspaceId,
            mailboxId: m.mailboxId,
            authorId: s.user.id,
            threadId: others.length && !replyDraft ? m.threadId : null,
            to: addressList(m.to),
            cc: addressList(m.cc),
            bcc: addressList(m.bcc),
            subject: m.subject,
            text: m.text,
            rev,
            updatedAt: new Date(),
          });
          if (attachments.length) await tx.update(mailAttachments).set({ draftId, messageId: null }).where(eq(mailAttachments.messageId, m.id));
        } else loose = attachments.map((a) => a.storageKey);
        await tx.delete(mailMessages).where(eq(mailMessages.id, m.id));
        if (!others.length) {
          await comments.removeEvery(tx, "thread", [t.id]);
          await core.forget(tx, "thread", [t.id]);
          await tx.delete(mailThreads).where(eq(mailThreads.id, t.id));
          await core.emit(tx, s, "mail", undefined, audience(b));
        } else {
          const latest = [...others].sort((a, c) => c.sentAt.getTime() - a.sentAt.getTime())[0]!;
          await tx.update(mailThreads).set({ snippet: latest.text.replace(/\s+/g, " ").trim().slice(0, 200), lastAt: latest.sentAt }).where(eq(mailThreads.id, t.id));
          await core.emit(tx, s, "mail", t.id, await readers(tx, b, t.id));
        }
      });
      for (const key of loose) await storage.deleteObject(key);
      return draftId;
    },

    /** Sets a mailbox's signature. Owners edit their own mailbox; shared ones need an admin. */
    async setSignature(session: Session | null, mailboxId: string, signature: string): Promise<void> {
      const s = core.allow(session, "editor");
      const box = await mustSeeBox(db, s, mailboxId);
      if (!box.ownerId) core.allow(s, "admin");
      const clean = noNul(signature).trim();
      if (clean.length > 4000) throw new TeamError("invalid", "The signature is too long (4,000 characters at most).");
      await db.update(mailboxes).set({ signature: clean || null }).where(eq(mailboxes.id, box.id));
      await core.emit(db, s, "mail", undefined, audience(box));
    },

    /** Templates this person can use: their own and the workspace's shared ones. */
    async snippets(session: Session | null): Promise<MailSnippet[]> {
      const s = core.allow(session, "viewer");
      return (await db.select().from(mailSnippets).where(canUseSnippet(s)).orderBy(sql`lower(${mailSnippets.title})`)).map(asSnippet);
    },

    async addSnippet(session: Session | null, input: { title: string; shortcut?: string | undefined; subject?: string | undefined; body: string; shared?: boolean | undefined }): Promise<string> {
      const s = core.allow(session, "editor");
      const fields = snippetFields(input);
      const id = newId("msn");
      const shared = input.shared === true;
      await db.insert(mailSnippets).values({ id, workspaceId: s.workspaceId, ownerId: s.user.id, shared, ...fields, updatedAt: new Date() });
      await core.emit(db, s, "mail", undefined, shared ? undefined : [s.user.id]);
      return id;
    },

    async updateSnippet(session: Session | null, id: string, input: { title: string; shortcut?: string | undefined; subject?: string | undefined; body: string; shared?: boolean | undefined }): Promise<void> {
      const s = core.allow(session, "editor");
      const fields = snippetFields(input);
      const [old] = await db.select().from(mailSnippets).where(and(eq(mailSnippets.id, id), canUseSnippet(s)));
      if (!old) throw notFound();
      const shared = input.shared === undefined ? old.shared : input.shared === true;
      await db.update(mailSnippets).set({ ...fields, shared, updatedAt: new Date() }).where(eq(mailSnippets.id, id));
      await core.emit(db, s, "mail", undefined, old.shared || shared ? undefined : [s.user.id]);
    },

    async removeSnippet(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [old] = await db.select().from(mailSnippets).where(and(eq(mailSnippets.id, id), canUseSnippet(s)));
      if (!old) throw notFound();
      await db.delete(mailSnippets).where(eq(mailSnippets.id, id));
      await core.emit(db, s, "mail", undefined, old.shared ? undefined : [s.user.id]);
    },

    /** Sets or clears "remind me if no reply" on a conversation. */
    async setFollowUp(session: Session | null, id: string, at: Date | null): Promise<boolean> {
      const s = core.allow(session, "editor");
      if (at) {
        const error = followUpError(at);
        if (error) throw new TeamError("invalid", error);
      }
      return file(s, id, (t) => {
        if (t.trashedAt) throw new TeamError("invalid", "This is in the trash. Restore it first.");
        return { set: { remindIfNoReplyAt: at, remindIfNoReplySetAt: at ? new Date() : null }, there: [] };
      });
    },

    async clearFollowUp(session: Session | null, id: string): Promise<boolean> {
      return service.setFollowUp(session, id, null);
    },

    /** Makes changes that are due in the accounts they're for. Returns how many conversations that was. */
    async pushChanges(): Promise<number> {
      let made = 0;
      for (;;) {
        const taken = await takeChanges();
        if (!taken) return made;
        const { box, threads } = taken;
        const received = await db.select({ threadId: mailMessages.threadId, id: mailMessages.messageId }).from(mailMessages).where(and(inArray(mailMessages.threadId, threads.map((t) => t.id)), eq(mailMessages.state, "received"))).orderBy(asc(mailMessages.sentAt), asc(mailMessages.id));
        const all = threads.map((t) => ({ t, change: changeOf(t, received.filter((m) => m.threadId === t.id).map((m) => m.id)), problem: null as MailProblem | null }));
        const real = all.filter((x) => x.change);
        try {
          if (real.length) (await signedIn(box, (auth) => transport.change(box.config!, auth, real.map((x) => x.change!)))).forEach((p, i) => (real[i]!.problem = p));
        } catch (e) {
          if (!(e instanceof MailProblem)) console.error(`Changing mail in the account of ${box.id} failed:`, e);
          for (const x of real) x.problem = e instanceof MailProblem ? e : new MailProblem("Something went wrong while changing mail in the account.", false);
        }
        let gaveUp = false;
        for (const { t, problem } of all) {
          // Changed again meanwhile: that's due already, with all of this in it.
          const same = and(eq(mailThreads.id, t.id), eq(mailThreads.changesRev, t.changesRev));
          if (!problem) {
            made++;
            await db.update(mailThreads).set({ changes: [], changesAt: null, changesTries: 0, changesError: null, changesDoneAt: new Date() }).where(same);
          } else if ((problem.permanent && !(problem.refused && box.config!.oauth)) || t.changesTries >= MAX_CHANGE_TRIES) {
            gaveUp = true;
            await db.update(mailThreads).set({ changesAt: null, changesError: problem.message }).where(same);
          } else {
            // With the sign-in withdrawn, it waits until the account is connected again.
            await db.update(mailThreads).set({ changesAt: new Date(Date.now() + Math.min(60_000 * 2 ** (t.changesTries - 1), MAX_WAIT)) }).where(same);
          }
        }
        if (gaveUp) await core.emit(db, box, "mail", undefined, audience(box));
      }
    },

    async threads(session: Session | null, query: ThreadQuery = {}): Promise<ThreadListItem[]> {
      const s = core.allow(session, "viewer");
      const view = query.view ?? "inbox";
      const now = new Date();
      const search = searchOf(query);
      const where = listed(s, query, search, now);
      const rows = await (search.text
        ? searchThreads(where, search.text, THREADS)
        : find(db)
            .where(where)
            .orderBy(view === "snoozed" ? asc(mailThreads.snoozedUntil) : view === "followups" ? asc(mailThreads.remindIfNoReplyAt) : view === "inbox" || view === "mine" ? sql`greatest(${mailThreads.lastAt}, ${mailThreads.wokeAt}) DESC` : desc(mailThreads.lastAt))
            .limit(THREADS));
      if (!rows.length) return [];
      const parts = await db.select({ threadId: mailMessages.threadId, from: mailMessages.from }).from(mailMessages).where(inArray(mailMessages.threadId, rows.map((r) => r.t.id))).orderBy(asc(mailMessages.sentAt));
      const shared = await core.sharedOnes("thread", rows.flatMap((r) => (r.b.ownerId ? [r.t.id] : [])));
      const labels = await labelsOn(s, rows.map((r) => r.t.id));
      return rows.map(({ t }) => {
        const own = parts.filter((p) => p.threadId === t.id);
        return { ...t, people: [...new Set(own.map((p) => p.from.name || p.from.address))], count: own.length, labels: labels.get(t.id) ?? [], isShared: shared.has(t.id), assigneeName: core.nameOf(s, t.assigneeId), needsFollowUp: isFollowUpDue(t.remindIfNoReplyAt, now) };
      });
    },

    async thread(session: Session | null, id: string) {
      const s = core.allow(session, "viewer");
      const { t, b } = await mustRead(db, s, id);
      const mine = b.ownerId === null || b.ownerId === s.user.id;
      const [originals, labels, rows, files, linked] = await Promise.all([
        db.select({ id: mailOriginals.messageId, rich: mailOriginals.rich, remote: mailOriginals.remote }).from(mailOriginals).innerJoin(mailMessages, eq(mailMessages.id, mailOriginals.messageId)).where(eq(mailMessages.threadId, id)),
        mine ? labelsOn(s, [id]) : new Map<string, MailLabel[]>(),
        db.select().from(mailMessages).where(eq(mailMessages.threadId, id)).orderBy(asc(mailMessages.sentAt), asc(mailMessages.id)),
        db.select({ a: mailAttachments }).from(mailAttachments).innerJoin(mailMessages, eq(mailMessages.id, mailAttachments.messageId)).where(eq(mailMessages.threadId, id)),
        core.linked(s, { kind: "thread", id }),
      ]);
      const messages: ThreadMessage[] = rows.map((m) => ({ ...m, original: originals.find((o) => o.id === m.id) ?? null, bcc: mine ? m.bcc : [], authorName: core.nameOf(s, m.authorId), attachments: files.filter((f) => f.a.messageId === m.id).map((f) => f.a) }));
      return { thread: t, mailbox: { id: b.id, name: b.name, address: b.address, shared: b.ownerId === null, mine, signature: b.signature }, messages, linked, labels: labels.get(id) ?? [] };
    },

    /**
     * Conversations with any of these addresses in them, or anyone at `domain`, that this
     * person can read: in mailboxes they can see, or shared with them. Newest first.
     */
    async withPeople(session: Session | null, who: { addresses?: string[] | undefined; domain?: string | null | undefined }, limit = 20): Promise<MailThreadRow[]> {
      const s = core.allow(session, "viewer");
      const people = peopleText(mailMessages);
      const about = [...new Set(who.addresses)].map((a) => ilike(people, containing(`"${a}"`)));
      if (who.domain) about.push(ilike(people, containing(`@${who.domain}"`)));
      if (!about.length) return [];
      const theirs = db.select({ id: mailMessages.threadId }).from(mailMessages).where(or(...about));
      const rows = await find(db).where(and(canRead(s), isNull(mailThreads.trashedAt), inArray(mailThreads.id, theirs))).orderBy(desc(mailThreads.lastAt)).limit(limit);
      return rows.map((r) => r.t);
    },

    /** The newest files that came or went in these conversations, out of those this person can read. */
    async filesIn(session: Session | null, threadIds: string[], limit = 50): Promise<{ id: string; name: string; size: number; threadId: string; sentAt: Date }[]> {
      const s = core.allow(session, "viewer");
      if (!threadIds.length) return [];
      return db
        .select({ id: mailAttachments.id, name: mailAttachments.name, size: mailAttachments.size, threadId: mailMessages.threadId, sentAt: mailMessages.sentAt })
        .from(mailAttachments)
        .innerJoin(mailMessages, eq(mailMessages.id, mailAttachments.messageId))
        .innerJoin(mailThreads, eq(mailThreads.id, mailMessages.threadId))
        .innerJoin(mailboxes, eq(mailboxes.id, mailThreads.mailboxId))
        .where(and(canRead(s), inArray(mailThreads.id, threadIds)))
        .orderBy(desc(mailMessages.sentAt), asc(mailAttachments.name))
        .limit(limit);
    },

    /** Reading in a shared mailbox marks it read for everyone, like a shared desk. Viewers don't count. */
    setUnread: (session: Session | null, id: string, unread: boolean): Promise<boolean> => file(session, id, (t) => (t.unread === unread ? null : { set: { unread }, there: ["seen"] })),

    setFlagged: (session: Session | null, id: string, flagged: boolean): Promise<boolean> => file(session, id, (t) => (t.flagged === flagged ? null : { set: { flagged }, there: ["flagged"] })),

    setArchived: (session: Session | null, id: string, archived: boolean): Promise<boolean> =>
      file(session, id, (t) => ({
        set: { archivedAt: archived ? new Date() : null, trashedAt: null, snoozedUntil: null, ...(archived ? { unread: false } : {}) },
        there: ["place", ...(archived && t.unread ? (["seen"] as const) : []), ...(t.trashedAt ? (["restored"] as const) : [])],
      })),

    /** Puts a thread in the trash, or back where it was. Nothing is deleted for good. */
    setTrashed: (session: Session | null, id: string, trashed: boolean): Promise<boolean> =>
      file(session, id, (t) =>
        (t.trashedAt !== null) === trashed ? null : { set: { trashedAt: trashed ? new Date() : null, snoozedUntil: null, ...(trashed ? { unread: false } : {}) }, there: ["place", ...(trashed ? (t.unread ? (["seen"] as const) : []) : (["restored"] as const))] },
      ),

    /** Takes a conversation out of the inbox until `until`, or with null puts it back now. */
    async snooze(session: Session | null, id: string, until: Date | null): Promise<boolean> {
      if (until && !(until.getTime() > Date.now() && until.getTime() < Date.now() + 5 * 366 * 86_400_000)) throw new TeamError("invalid", "Choose a time in the future.");
      const s = core.allow(session, "editor");
      return file(s, id, (t) => {
        if (t.trashedAt) throw new TeamError("invalid", "This is in the trash. Restore it first.");
        return { set: { snoozedUntil: until, snoozedBy: until && s.user.id, archivedAt: null }, there: t.archivedAt ? ["place"] : [] };
      });
    },

    /** Worker: puts conversations whose time has come back in the inbox, unread. Returns how many. */
    async wake(): Promise<number> {
      return db.transaction(async (tx) => {
        const due = await find(tx).where(lte(mailThreads.snoozedUntil, new Date())).orderBy(asc(mailThreads.snoozedUntil)).limit(100).for("update", { of: mailThreads, skipLocked: true });
        for (const { t, b } of due) {
          await tx.update(mailThreads).set({ snoozedUntil: null, wokeAt: new Date(), unread: true }).where(eq(mailThreads.id, t.id));
          if (!t.unread) await alsoThere(tx, b, t.id, ["seen"]);
          const who = b.ownerId ?? t.assigneeId ?? t.snoozedBy;
          if (who) await core.notify(tx, { workspaceId: b.workspaceId }, who, "mail", { kind: "thread", id: t.id }, `Back in the inbox: ${t.subject}`);
          await core.emit(tx, { workspaceId: b.workspaceId }, "mail", t.id, await readers(tx, b, t.id));
        }
        return due.length;
      });
    },

    /** How conversations are now, to be able to put them back. Those this person may not file are left out. */
    async statesOf(session: Session | null, ids: string[]): Promise<MailState[]> {
      const s = core.allow(session, "editor");
      if (!ids.length) return [];
      const some = ids.slice(0, MAX_AT_ONCE);
      // Counted first: one that arrives in between then stops the undo, rather than being hidden by it.
      const came = await cameTo(db, some);
      return (await find(db).where(and(canSeeBox(s), inArray(mailThreads.id, some)))).map(({ t }) => ({ id: t.id, unread: t.unread, flagged: t.flagged, archivedAt: t.archivedAt, trashedAt: t.trashedAt, snoozedUntil: t.snoozedUntil, snoozedBy: t.snoozedBy, mutedAt: t.mutedAt, lastAt: t.lastAt, came: came.get(t.id) ?? 0 }));
    },

    /** Undo: puts conversations back as they were. One that mail has come into since is left alone. Returns how many it put back. */
    async putBack(session: Session | null, states: MailState[]): Promise<number> {
      const s = core.allow(session, "editor");
      if (!states.length) return 0;
      const same = (a: Date | null, b: Date | null) => a?.getTime() === b?.getTime();
      return (
        await forEach(states.map((x) => x.id), (id) => {
          const was = states.find((x) => x.id === id)!;
          return file(s, id, async (t, tx) => {
            if (!same(t.lastAt, was.lastAt) || ((await cameTo(tx, [id])).get(id) ?? 0) !== was.came) return null;
            const place = !same(t.archivedAt, was.archivedAt) || !same(t.trashedAt, was.trashedAt);
            return {
              set: { unread: was.unread, flagged: was.flagged, archivedAt: was.archivedAt, trashedAt: was.trashedAt, snoozedUntil: was.snoozedUntil, mutedAt: was.mutedAt, ...(was.snoozedUntil ? { snoozedBy: was.snoozedBy && core.canStill(s.workspaceId, was.snoozedBy, "viewer") ? was.snoozedBy : s.user.id } : {}) },
              there: [...(t.unread !== was.unread ? (["seen"] as const) : []), ...(t.flagged !== was.flagged ? (["flagged"] as const) : []), ...(place ? (["place"] as const) : []), ...(t.trashedAt && !was.trashedAt ? (["restored"] as const) : [])],
            };
          });
        })
      ).done;
    },

    /** Marks everything unread that a list has in it as read, however long the list. Returns which those were. */
    async markAllRead(session: Session | null, query: ThreadQuery = {}): Promise<string[]> {
      const s = core.allow(session, "editor");
      const search = searchOf(query);
      const where = and(listed(s, query, search, new Date()), eq(mailThreads.unread, true));
      const rows = search.text ? await searchThreads(where, search.text, MAX_MARKED) : await find(db).where(where).orderBy(desc(mailThreads.lastAt)).limit(MAX_MARKED);
      return service.markSeveral(s, rows.map((r) => r.t.id), false);
    },

    /** Marks conversations read, or unread again. Returns the ones that changed. */
    async markSeveral(session: Session | null, ids: string[], unread: boolean): Promise<string[]> {
      const s = core.allow(session, "editor");
      if (!ids.length) return [];
      return db.transaction(async (tx) => {
        const rows = await find(tx).where(and(canSeeBox(s), inArray(mailThreads.id, ids.slice(0, MAX_MARKED)), eq(mailThreads.unread, !unread))).orderBy(asc(mailThreads.id)).for("update", { of: mailThreads });
        for (const b of new Map(rows.map((r) => [r.b.id, r.b])).values()) {
          const own = rows.filter((r) => r.b.id === b.id).map((r) => r.t.id);
          await tx.update(mailThreads).set({ unread }).where(inArray(mailThreads.id, own));
          await alsoThere(tx, b, own, ["seen"]);
          await core.emit(tx, s, "mail", undefined, audience(b));
        }
        return rows.map((r) => r.t.id);
      });
    },

    /**
     * Mutes a conversation for everyone who works from its mailbox: it leaves the inbox, answers don't
     * bring it back, and nobody is told of them. Unmuting leaves it where it is.
     */
    setMuted: (session: Session | null, id: string, on: boolean): Promise<boolean> =>
      file(session, id, (t) =>
        (t.mutedAt !== null) === on ? null : on ? { set: { mutedAt: new Date(), archivedAt: t.archivedAt ?? new Date(), snoozedUntil: null, unread: false }, there: [...(t.archivedAt ? [] : (["place"] as const)), ...(t.unread ? (["seen"] as const) : [])] } : { set: { mutedAt: null }, there: [] },
      ),

    // ---- What people here say about mail in a shared mailbox. It's kept apart from the messages, which are all that's ever sent.

    async notes(session: Session | null, id: string): Promise<HistoryItem[]> {
      const s = core.allow(session, "viewer");
      const { b } = await mustSeeThread(db, s, id);
      return b.ownerId ? [] : (await comments.history(s, { kind: "thread", id })).filter((h) => h.type === "comment" && !h.row.deletedAt);
    },
    async addNote(session: Session | null, id: string, body: string): Promise<void> {
      const s = core.allow(session, "viewer");
      const { t, b } = await mustSeeThread(db, s, id);
      if (b.ownerId) throw new TeamError("invalid", "Nobody else sees mail in a personal mailbox, so there's nobody to write a note to.");
      const about = { kind: "thread", id };
      await comments.add(s, about, body, [t.assigneeId, ...(await comments.authors(about))], "mail");
    },
    /** Tells others with this conversation open that someone is looking at it, answering it, or has left. Nothing is kept. */
    async here(session: Session | null, id: string, doing: "looking" | "writing" | "gone", /** They may have it open more than once. */ tab = ""): Promise<void> {
      const s = core.allow(session, "viewer");
      const { b } = await mustSeeThread(db, s, id);
      if (!b.ownerId) await core.emit(db, s, "mail", id, undefined, JSON.stringify({ who: s.user.id, name: s.user.name, doing, tab: tab.slice(0, 40) }));
    },

    // ---- Rules

    /** This person's own rules, and everyone's for shared mailboxes. */
    async rules(session: Session | null): Promise<MailRuleView[]> {
      const s = core.allow(session, "viewer");
      const rows = await db.select({ r: mailRules, b: mailboxes }).from(mailRules).leftJoin(mailboxes, eq(mailboxes.id, mailRules.mailboxId)).where(ruleFor(s)).orderBy(asc(mailRules.createdAt), asc(mailRules.id));
      return rows.map(({ r, b }) => ({ ...r, mailboxName: b?.name ?? null, ownerName: core.nameOf(s, r.ownerId)!, stopped: !core.canStill(s.workspaceId, r.ownerId, "editor") }));
    },
    /** Adds a rule, or changes one. Whoever changes it has it from then on. */
    async saveRule(session: Session | null, id: string | null, input: MailRuleInput): Promise<string> {
      const s = core.allow(session, "editor");
      const set = await cleanRule(s, input);
      if (id) {
        const [now] = await db.update(mailRules).set({ ...set, ownerId: s.user.id }).where(and(eq(mailRules.id, id), inArray(mailRules.id, db.select({ id: mailRules.id }).from(mailRules).leftJoin(mailboxes, eq(mailboxes.id, mailRules.mailboxId)).where(ruleFor(s))))).returning({ id: mailRules.id });
        if (!now) throw new TeamError("not_found", "That rule isn't there any more.");
      } else await db.insert(mailRules).values({ id: (id = newId("mrl")), workspaceId: s.workspaceId, ownerId: s.user.id, ...set });
      await core.emit(db, s, "mail", undefined, set.mailboxId ? undefined : [s.user.id]);
      return id;
    },
    async removeRule(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [r] = await db.select({ id: mailRules.id }).from(mailRules).leftJoin(mailboxes, eq(mailboxes.id, mailRules.mailboxId)).where(and(eq(mailRules.id, id), ruleFor(s)));
      if (!r) return;
      await db.delete(mailRules).where(eq(mailRules.id, id));
      await core.emit(db, s, "mail");
    },
    /** Blocks whoever wrote a message, in the mailbox it came to or, if that's this person's own, in all of theirs. The conversation goes to the trash. */
    async blockSender(session: Session | null, threadId: string, address: string): Promise<string> {
      const s = core.allow(session, "editor");
      const { b } = await mustSeeThread(db, s, threadId);
      const who = address.trim().toLowerCase();
      const wrote = await db.select({ from: mailMessages.from }).from(mailMessages).where(and(eq(mailMessages.threadId, threadId), eq(mailMessages.state, "received")));
      if (!EMAIL.test(who) || !wrote.some((m) => m.from.address.toLowerCase() === who)) throw new TeamError("invalid", "That isn't who wrote in this conversation.");
      if (who === b.address.toLowerCase()) throw new TeamError("invalid", "That's this mailbox's own address, so it can't be blocked.");
      const mailboxId = b.ownerId ? null : b.id;
      const [had] = await db.select({ id: mailRules.id }).from(mailRules).leftJoin(mailboxes, eq(mailboxes.id, mailRules.mailboxId)).where(and(ruleFor(s), eq(mailRules.block, true), eq(mailRules.from, who), mailboxId ? eq(mailRules.mailboxId, mailboxId) : isNull(mailRules.mailboxId)));
      const id = had?.id ?? (await service.saveRule(s, null, { mailboxId, from: who, block: true }));
      await service.setTrashed(s, threadId, true);
      return id;
    },

    // ---- Searches people keep

    async searches(session: Session | null): Promise<MailSearchRow[]> {
      const s = core.allow(session, "viewer");
      return db.select().from(mailSearches).where(and(eq(mailSearches.workspaceId, s.workspaceId), eq(mailSearches.ownerId, s.user.id))).orderBy(sql`lower(${mailSearches.name})`);
    },
    async saveSearch(session: Session | null, input: { name: string; q: string; view?: string | undefined; mailboxId?: string | undefined }): Promise<string> {
      const s = core.allow(session, "viewer");
      const name = required(input.name, "The name", 60);
      const q = required(input.q, "The search", 500);
      if (input.mailboxId) await mustSeeBox(db, s, input.mailboxId);
      if ((await service.searches(s)).length >= 50) throw new TeamError("invalid", "Keep 50 searches at most. Remove one first.");
      const id = newId("mse");
      await db.insert(mailSearches).values({ id, workspaceId: s.workspaceId, ownerId: s.user.id, name, q, view: input.view || "all", mailboxId: input.mailboxId ?? null });
      return id;
    },
    async removeSearch(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "viewer");
      await db.delete(mailSearches).where(and(eq(mailSearches.id, id), eq(mailSearches.workspaceId, s.workspaceId), eq(mailSearches.ownerId, s.user.id)));
    },

    /** Does one thing to several conversations. Ones that are gone meanwhile are passed over. */
    async fileAll(session: Session | null, ids: string[], what: Filing | { until: Date }): Promise<Several> {
      const one = (id: string) => {
        if (typeof what === "object") return service.snooze(session, id, what.until);
        if (what === "archive" || what === "inbox") return service.setArchived(session, id, what === "archive");
        if (what === "trash" || what === "restore") return service.setTrashed(session, id, what === "trash");
        if (what === "flag" || what === "unflag") return service.setFlagged(session, id, what === "flag");
        return service.setUnread(session, id, what === "unread");
      };
      return forEach(ids, one);
    },

    async labels(session: Session | null): Promise<MailLabel[]> {
      const s = core.allow(session, "viewer");
      return (await db.select().from(mailLabels).where(canUse(s)).orderBy(sql`lower(${mailLabels.name})`)).map(asLabel);
    },

    async addLabel(session: Session | null, input: { name: string; shared: boolean }): Promise<string> {
      const s = core.allow(session, "editor");
      const id = newId("mlb");
      const rows = await db.insert(mailLabels).values({ id, workspaceId: s.workspaceId, ownerId: input.shared ? null : s.user.id, name: labelName(input.name), createdBy: s.user.id }).onConflictDoNothing().returning({ id: mailLabels.id });
      if (!rows.length) throw new TeamError("invalid", "There's a label with that name already.");
      await core.emit(db, s, "mail", undefined, input.shared ? undefined : [s.user.id]);
      return id;
    },

    async renameLabel(session: Session | null, id: string, name: string): Promise<void> {
      const s = core.allow(session, "editor");
      const to = labelName(name);
      const label = await mustUse(db, s, id);
      const same = await db.select({ id: mailLabels.id }).from(mailLabels).where(and(canUse(s), label.ownerId ? isNotNull(mailLabels.ownerId) : isNull(mailLabels.ownerId), sql`lower(${mailLabels.name}) = lower(${to})`, ne(mailLabels.id, id)));
      if (same.length) throw new TeamError("invalid", "There's a label with that name already.");
      await db.update(mailLabels).set({ name: to }).where(eq(mailLabels.id, id));
      await core.emit(db, s, "mail", undefined, label.ownerId ? [label.ownerId] : undefined);
    },

    /** Removes a label, and takes it off every conversation. The conversations stay. */
    async removeLabel(session: Session | null, id: string): Promise<void> {
      const s = core.allow(session, "editor");
      const label = await mustUse(db, s, id);
      await db.delete(mailLabels).where(eq(mailLabels.id, id));
      await core.emit(db, s, "mail", undefined, label.ownerId ? [label.ownerId] : undefined);
    },

    /** Puts a label on conversations, or takes it off. Those in the other kind of mailbox are passed over. */
    async setLabel(session: Session | null, ids: string[], labelId: string, on: boolean): Promise<Several> {
      const s = core.allow(session, "editor");
      const label = await mustUse(db, s, labelId);
      return forEach(ids, (id) =>
        db.transaction(async (tx) => {
          const { b } = await mustSeeThread(tx, s, id);
          if ((b.ownerId === null) !== (label.ownerId === null)) throw new TeamError("invalid", label.ownerId ? "That label is for your own mailboxes. Shared ones use the team's labels." : "That label is for shared mailboxes. Your own use your labels.");
          if (on) await tx.insert(mailThreadLabels).values({ threadId: id, labelId }).onConflictDoNothing();
          else await tx.delete(mailThreadLabels).where(and(eq(mailThreadLabels.threadId, id), eq(mailThreadLabels.labelId, labelId)));
          await core.emit(tx, s, "mail", id, await readers(tx, b, id));
          return true;
        }),
      );
    },

    /** A message as its sender laid it out, cleaned. To be shown only under `originalCsp`. */
    async original(session: Session | null, messageId: string, options: Omit<ShowOptions, "inline">): Promise<string> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ threadId: mailMessages.threadId, html: mailOriginals.html }).from(mailOriginals).innerJoin(mailMessages, eq(mailMessages.id, mailOriginals.messageId)).where(eq(mailMessages.id, messageId));
      if (!r) throw notFound();
      await mustRead(db, s, r.threadId);
      const inline = new Map<string, string>();
      if (/cid:/i.test(r.html)) {
        let room = MAX_INLINE;
        for (const a of await db.select().from(mailAttachments).where(and(eq(mailAttachments.messageId, messageId), isNotNull(mailAttachments.contentId)))) {
          // The type is what the file is, not what the sender says.
          if (a.size > room) continue;
          const object = await storage.getObject(a.storageKey);
          if (!object) continue;
          const parts: Buffer[] = [];
          for await (const part of object.body) parts.push(part as Buffer);
          const content = Buffer.concat(parts);
          const type = sniffType(content);
          if (!type || !/^image\/(?:png|jpeg|gif|webp)$/.test(type)) continue;
          room -= a.size;
          inline.set(a.contentId!, `data:${type};base64,${content.toString("base64")}`);
        }
      }
      return cleanHtml(r.html, { ...options, inline });
    },

    /** Gives a thread in a shared mailbox to someone, or to nobody. */
    async assign(session: Session | null, id: string, userId: string | null): Promise<void> {
      const s = core.allow(session, "editor");
      core.mustBeMember(s, userId);
      await db.transaction(async (tx) => {
        const { t, b } = await mustSeeThread(tx, s, id);
        if (b.ownerId) throw new TeamError("invalid", "Mail in a personal mailbox can't be assigned: nobody else can see it.");
        if (t.assigneeId === userId) return;
        await tx.update(mailThreads).set({ assigneeId: userId }).where(eq(mailThreads.id, id));
        if (userId) await core.notify(tx, s, userId, "assigned", { kind: "thread", id }, t.subject);
        await core.emit(tx, s, "mail", id);
      });
    },

    /** Keeps a file for a message this person is writing. Nobody can open it until it's sent. */
    async attach(session: Session | null, name: string, bytes: Uint8Array): Promise<{ id: string; name: string; size: number }> {
      const s = core.allow(session, "editor");
      const clean = cleanFileName(name);
      if (!bytes.byteLength) throw new TeamError("invalid", `"${clean}" is empty.`);
      if (bytes.byteLength > LIMITS.attachment) throw new TeamError("invalid", `"${clean}" is too big. A message can carry ${LIMITS.attachment / 1_000_000} MB.`);
      const file = await keep(s.workspaceId, { name: clean, mimeType: sniffType(bytes) ?? "application/octet-stream", content: bytes });
      try {
        await db.insert(mailAttachments).values({ ...file, uploadedBy: s.user.id });
      } catch (e) {
        await storage.deleteObject(file.storageKey).catch((x: unknown) => console.error("Couldn't tidy up after a failed upload:", x));
        throw e;
      }
      return { id: file.id, name: clean, size: file.size };
    },

    /** Takes back uploads that weren't sent. Any that were stay with their message, and any on a draft stay until it's saved without them: another window may have them too. */
    async detach(session: Session | null, ids: string[]): Promise<void> {
      const s = core.allow(session, "editor");
      if (ids.length) await discard(and(inArray(mailAttachments.id, ids), uploadOf(s), isNull(mailAttachments.draftId)));
    },

    /** What this person has started writing, newest first. */
    async drafts(session: Session | null, query: { mailboxId?: string | undefined; q?: string | undefined } = {}): Promise<DraftListItem[]> {
      const s = core.allow(session, "viewer");
      const q = query.q?.trim() && like(query.q);
      const rows = await db
        .select({ d: mailDrafts, name: mailboxes.name })
        .from(mailDrafts)
        .innerJoin(mailboxes, eq(mailboxes.id, mailDrafts.mailboxId))
        .where(and(ownDrafts(s), query.mailboxId ? eq(mailboxes.id, query.mailboxId) : undefined, q ? or(...[mailDrafts.subject, mailDrafts.text, mailDrafts.to, mailDrafts.cc, mailDrafts.bcc].map((c) => ilike(c, q))) : undefined))
        .orderBy(desc(mailDrafts.updatedAt))
        .limit(THREADS);
      return rows.map(({ d, name }) => ({ ...d, mailboxName: name }));
    },

    /** One of this person's drafts, by its ID or as their answer in a thread. Null if there isn't one. */
    async draft(session: Session | null, which: { id: string } | { threadId: string }): Promise<DraftView | null> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ d: mailDrafts }).from(mailDrafts).innerJoin(mailboxes, eq(mailboxes.id, mailDrafts.mailboxId)).where(and(ownDrafts(s), "id" in which ? eq(mailDrafts.id, which.id) : eq(mailDrafts.threadId, which.threadId)));
      if (!r) return null;
      const attachments = await db.select({ id: mailAttachments.id, name: mailAttachments.name, size: mailAttachments.size }).from(mailAttachments).where(eq(mailAttachments.draftId, r.d.id)).orderBy(asc(mailAttachments.createdAt), asc(mailAttachments.id));
      return { ...r.d, attachments };
    },

    /**
     * Keeps what someone has written so far. With nothing in it, there's no draft.
     * Refuses if another form has saved the draft since this one opened it.
     * `leaving` tells this person's open pages, which then show it as it was left.
     */
    async saveDraft(session: Session | null, key: DraftKey, input: Omit<ComposeInput, "draft">, leaving = false): Promise<void> {
      const s = core.allow(session, "editor");
      if (!DRAFT_KEY.test(key.id) || !DRAFT_KEY.test(key.rev)) throw new TeamError("invalid", "That isn't a draft.");
      const field = (value: string | undefined, what: string, max: number) => {
        const text = noNul(value ?? "");
        if (text.length > max) throw new TeamError("invalid", `${what} is too long (${max.toLocaleString("en-GB")} characters at most).`);
        return text;
      };
      const written = { to: field(input.to, "To", 20_000), cc: field(input.cc, "Cc", 20_000), bcc: field(input.bcc, "Bcc", 20_000), subject: field(input.subject, "The subject", 500), text: field(input.text, "The message", MAX_WRITTEN) };
      const files = [...new Set(input.attachments)];
      if (files.length > LIMITS.mailAttachments) throw new TeamError("invalid", `Attach ${LIMITS.mailAttachments} files at most.`);
      const has = (v: string) => v.trim() !== "";
      // An answer is addressed before anyone has written a word of it.
      const empty = !files.length && !has(written.text) && (input.threadId ? true : ![written.to, written.cc, written.bcc, written.subject].some(has));
      await db.transaction(async (tx) => {
        const box = await mustSeeBox(tx, s, input.mailboxId);
        if (input.threadId && (await mustSeeThread(tx, s, input.threadId)).t.mailboxId !== box.id) throw new TeamError("invalid", "Reply from the mailbox the message came to.");
        let changed = leaving;
        if (empty) {
          changed = (await tx.delete(mailDrafts).where(sameDraft(s, key)).returning({ id: mailDrafts.id })).length > 0 || leaving;
        } else {
          const set = { ...written, mailboxId: box.id, rev: key.rev, updatedAt: new Date() };
          const kept = await tx.update(mailDrafts).set(set).where(sameDraft(s, key)).returning({ id: mailDrafts.id });
          if (!kept.length) {
            const made = await tx.insert(mailDrafts).values({ id: key.id, workspaceId: s.workspaceId, authorId: s.user.id, threadId: input.threadId ?? null, ...set }).onConflictDoNothing().returning({ id: mailDrafts.id });
            if (!made.length) throw new TeamError("conflict", "This draft was changed in another window, so it's not being saved here. Open it again from Drafts to go on with the newer one.");
            changed = true;
          }
          await tx.update(mailAttachments).set({ draftId: null }).where(eq(mailAttachments.draftId, key.id));
          if (files.length) {
            const got = await tx.update(mailAttachments).set({ draftId: key.id }).where(and(inArray(mailAttachments.id, files), uploadOf(s), isNull(mailAttachments.messageId), isNull(mailAttachments.draftId))).returning({ id: mailAttachments.id });
            if (got.length !== files.length) throw lostFile();
          }
        }
        // Only a draft appearing or going is news to other pages; every few words would be too much.
        if (changed) await core.emit(tx, s, "mail", undefined, [s.user.id]);
      });
    },

    /** Throws a draft away, with its files. Refuses if another form has saved it since. */
    async discardDraft(session: Session | null, key: DraftKey): Promise<void> {
      const s = core.allow(session, "editor");
      const own = sameDraft(s, key);
      const files = await db.select({ id: mailAttachments.id }).from(mailAttachments).innerJoin(mailDrafts, eq(mailDrafts.id, mailAttachments.draftId)).where(own);
      const gone = await db.delete(mailDrafts).where(own).returning({ id: mailDrafts.id });
      if (!gone.length) {
        const [newer] = await db.select({ id: mailDrafts.id }).from(mailDrafts).where(and(eq(mailDrafts.id, key.id), eq(mailDrafts.workspaceId, s.workspaceId), eq(mailDrafts.authorId, s.user.id)));
        if (newer) throw new TeamError("conflict", "This draft was changed in another window, so it wasn't thrown away. Open it again from Drafts to see the newer one.");
        return;
      }
      if (files.length) await discard(and(inArray(mailAttachments.id, files.map((f) => f.id)), isNull(mailAttachments.draftId)));
      await core.emit(db, s, "mail", undefined, [s.user.id]);
    },

    /**
     * Starts forwarding a message: a draft with its text quoted and copies of its
     * files, for this person to address. Gives back the one they have if they've
     * started already.
     */
    async forward(session: Session | null, messageId: string): Promise<string> {
      const s = core.allow(session, "editor");
      const [m] = await db.select().from(mailMessages).where(eq(mailMessages.id, messageId));
      if (!m) throw notFound();
      await mustSeeThread(db, s, m.threadId);
      const started = async () => (await db.select({ id: mailDrafts.id }).from(mailDrafts).where(and(eq(mailDrafts.forwardOf, m.id), eq(mailDrafts.authorId, s.user.id))))[0]?.id;
      const before = await started();
      if (before) return before;
      if (m.text === TOO_LARGE || m.text === UNREADABLE) throw new TeamError("invalid", "This message couldn't be brought in here, so it can't be forwarded from here. Forward it from your mail account.");
      const who = (a: MailAddress) => (a.name ? `${a.name} <${a.address}>` : a.address);
      const cut = m.text.length > MAX_FORWARDED;
      const text = [
        "\n\n---------- Forwarded message ----------",
        `From: ${who(m.from)}`,
        `Date: ${m.sentAt.toUTCString()}`,
        `Subject: ${m.subject}`,
        `To: ${m.to.map(who).join(", ")}`,
        ...(m.cc.length ? [`Cc: ${m.cc.map(who).join(", ")}`] : []),
        "",
        noNul(m.text.slice(0, MAX_FORWARDED)) + (cut ? "\n\n[The rest of this message was left out because it's too long.]" : ""),
      ].join("\n");
      let files: Incoming["attachments"];
      try {
        files = await filesOf(m.id);
      } catch (e) {
        if (e instanceof MailProblem) throw new TeamError("invalid", "A file on this message is missing from storage, so it can't be forwarded.");
        throw e;
      }
      const id = newId("mdr").toLowerCase();
      const copies: Awaited<ReturnType<typeof keep>>[] = [];
      let made = false;
      try {
        for (const f of files) copies.push(await keep(s.workspaceId, f));
        made = await db.transaction(async (tx) => {
          const subject = (/^fwd?:/i.test(m.subject) ? m.subject : `Fwd: ${m.subject}`).trim().slice(0, 500);
          const rows = await tx.insert(mailDrafts).values({ id, workspaceId: s.workspaceId, mailboxId: m.mailboxId, authorId: s.user.id, forwardOf: m.id, subject, text, rev: id, updatedAt: new Date() }).onConflictDoNothing().returning({ id: mailDrafts.id });
          if (!rows.length) return false;
          if (copies.length) await tx.insert(mailAttachments).values(copies.map((c) => ({ ...c, uploadedBy: s.user.id, draftId: id })));
          await core.emit(tx, s, "mail", undefined, [s.user.id]);
          return true;
        });
      } finally {
        if (!made) for (const c of copies) await storage.deleteObject(c.storageKey).catch((e: unknown) => console.error("Couldn't tidy up after a forward that wasn't made:", e));
      }
      // Pressed twice at once: the other one made it.
      const now = made ? id : await started();
      if (!now) throw notFound();
      return now;
    },

    /** Worker: removes uploads that were never sent and aren't on a draft. */
    async tidy(): Promise<void> {
      await discard(and(isNull(mailAttachments.draftId), lte(mailAttachments.createdAt, new Date(Date.now() - UNSENT_MS))));
    },

    /** Puts a message in the outbox. Call `deliver` to send it now, or the worker will. */
    async compose(session: Session | null, input: ComposeInput): Promise<MailMessageRow> {
      const s = core.allow(session, "editor");
      const to = parseAddresses(input.to, "To");
      const cc = parseAddresses(input.cc ?? "", "Cc");
      const bcc = parseAddresses(input.bcc ?? "", "Bcc");
      if (!to.length && !cc.length && !bcc.length) throw new TeamError("invalid", "Say who it's to.");
      const text = noNul(required(input.text, "The message", MAX_WRITTEN));
      return db.transaction(async (tx) => {
        const box = await mustSeeBox(tx, s, input.mailboxId);
        const subject = optional(input.subject, "The subject", 500).replace(/[\r\n]+/g, " ");
        if (input.threadId) {
          const { t } = await mustSeeThread(tx, s, input.threadId);
          if (t.mailboxId !== box.id) throw new TeamError("invalid", "Reply from the mailbox the message came to.");
        }
        const sent = await queue(tx, s, box, { to, cc, bcc, subject, text, threadId: input.threadId, attachments: input.attachments, draft: input.draft, sendAt: input.sendAt, remindIfNoReplyAt: input.remindIfNoReplyAt });
        // A newer version saved in another window stays.
        if (input.draft) await tx.delete(mailDrafts).where(sameDraft(s, input.draft));
        return sent;
      });
    },

    /** Tries a failed message again. */
    async retry(session: Session | null, messageId: string): Promise<void> {
      const s = core.allow(session, "editor");
      const [m] = await db.select().from(mailMessages).where(eq(mailMessages.id, messageId));
      if (!m) throw notFound();
      await mustSeeThread(db, s, m.threadId);
      await db.update(mailMessages).set({ state: "queued", attempts: 0, error: null, nextAttemptAt: new Date() }).where(and(eq(mailMessages.id, messageId), eq(mailMessages.state, "failed")));
    },

    async attachment(session: Session | null, id: string): Promise<MailAttachmentRow & { threadId: string; shared: boolean }> {
      const s = core.allow(session, "viewer");
      const [r] = await db.select({ a: mailAttachments, threadId: mailMessages.threadId }).from(mailAttachments).innerJoin(mailMessages, eq(mailMessages.id, mailAttachments.messageId)).where(eq(mailAttachments.id, id));
      if (!r) throw notFound();
      const { b } = await mustRead(db, s, r.threadId);
      return { ...r.a, threadId: r.threadId, shared: b.ownerId === null };
    },

    /** Checks the mailboxes this person can see for new mail. */
    async check(session: Session | null): Promise<void> {
      const s = core.allow(session, "viewer");
      await Promise.all((await db.select().from(mailboxes).where(canSeeBox(s))).map((b) => receive(b, true)));
    },

    /** Worker: checks every mailbox, except those that failed and are waiting to be tried again. */
    async receiveAll(): Promise<void> {
      const due = await db.select().from(mailboxes).where(and(eq(mailboxes.transport, "imap"), or(isNull(mailboxes.nextSyncAt), lte(mailboxes.nextSyncAt, new Date()))));
      await Promise.all(
        Array.from({ length: AT_ONCE }, async () => {
          for (let box = due.shift(); box; box = due.shift()) await receive(box);
        }),
      );
    },

    /** Worker, and right after sending: sends everything due in the outbox. Safe to run in several places at once. */
    async deliver(): Promise<number> {
      const now = new Date();
      // Interrupted halfway: it may have gone out, so a person decides whether to send it again.
      const stuck = await db.select().from(mailMessages).where(and(eq(mailMessages.state, "sending"), lte(mailMessages.nextAttemptAt, now)));
      for (const m of stuck) await finish(m, { state: "failed", error: "Sending was interrupted, so it may or may not have arrived. Check before trying again." });
      let sent = 0;
      for (;;) {
        const m = await db.transaction(async (tx) => {
          const now = new Date();
          const [next] = await tx
            .select()
            .from(mailMessages)
            .where(and(eq(mailMessages.state, "queued"), lte(mailMessages.nextAttemptAt, now), or(isNull(mailMessages.sendAt), lte(mailMessages.sendAt, now))))
            .orderBy(asc(mailMessages.nextAttemptAt))
            .limit(1)
            .for("update", { skipLocked: true });
          if (!next) return null;
          const [claimed] = await tx.update(mailMessages).set({ state: "sending", attempts: next.attempts + 1, nextAttemptAt: new Date(Date.now() + 10 * 60_000), ...(next.sendAt ? { sentAt: now } : {}) }).where(eq(mailMessages.id, next.id)).returning();
          return claimed!;
        });
        if (!m) return sent;
        try {
          const shown = await sendOne(m);
          sent++;
          await finish(m, { state: "sent", error: null, nextAttemptAt: null, ...(shown !== null ? { text: shown } : {}) });
        } catch (e) {
          const problem = e instanceof MailProblem ? e : new MailProblem("Something went wrong while sending.", false);
          if (!(e instanceof MailProblem)) console.error(`Sending ${m.id} failed:`, e);
          if (problem.permanent || m.attempts >= MAX_ATTEMPTS) await finish(m, { state: "failed", error: problem.message, nextAttemptAt: null });
          else await finish(m, { state: "queued", error: problem.message, nextAttemptAt: new Date(Date.now() + 60_000 * 2 ** m.attempts) });
        }
      }
    },
  };

  return {
    service,
    /** For the calendar, which sends invitations and hears the answers. */
    invitations: {
      queue,
      mustSeeBox,
      onAnswer(handler: AnswerHandler) {
        onAnswer = handler;
      },
    },
  };
}
export type Invitations = ReturnType<typeof createMail>["invitations"];
