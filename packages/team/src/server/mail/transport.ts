/** Talking to a real mail account: IMAP to receive, SMTP to send. */
import { ImapFlow, type FetchMessageObject } from "imapflow";
import nodemailer from "nodemailer";
import type { MailboxConfig } from "../db/schema";

export interface FetchedMail {
  uid: number;
  /** The raw message, or null if it's over the size limit. */
  source: Buffer | null;
  /** From the server, for messages too large to fetch. */
  envelope: { from: string; subject: string; messageId: string; date: Date };
}
export interface Cursor {
  uidValidity: string | null;
  lastUid: number;
}

/** Where mail someone received belongs, in the account. */
export type Place = "inbox" | "archive" | "trash";
/** What to make so in the account for one conversation. Anything left out stays as it is. */
export interface AccountChange {
  /** The Message-IDs of what was received in it, oldest first. */
  ids: string[];
  /** Unread only means the newest. */
  seen?: boolean | undefined;
  /** On goes on the newest; off comes off all of them. */
  flagged?: boolean | undefined;
  place?: Place | undefined;
  /** It was in the trash here, so take it out of there. Otherwise what's in the trash is left alone. */
  restored?: boolean | undefined;
}

/** A folder that's kept in step, as it was when last looked at. */
export interface FolderState {
  place: Place | "sent";
  path: string;
  uidValidity: string;
  /** Messages before this one are older than what's kept in step. */
  firstUid: number;
  /** Same as last time: nothing in the folder has changed. Null when the server can't tell. */
  key: string | null;
  modseq: string | null;
}
/** One message in one folder. */
export interface FolderCopy {
  uid: number;
  /** Null when it has none, and so can't be recognised. */
  messageId: string | null;
  seen: boolean;
  flagged: boolean;
  draft: boolean;
  arrivedAt: Date;
}
export interface FolderNews {
  state: FolderState;
  /** Everything known about the folder before is void: it's another one, or its messages were renumbered. */
  fresh: boolean;
  added: FolderCopy[];
  changed: Pick<FolderCopy, "uid" | "seen" | "flagged">[];
  gone: number[];
}
export interface FolderWatcher {
  /** Only mail that arrived since then is looked at the first time. */
  since: Date;
  folders: FolderState[];
  known(place: FolderState["place"]): Promise<number[]>;
  /** What's new in a folder, or null if the account has no such folder. */
  found(place: FolderState["place"], news: FolderNews | null): Promise<void>;
  /** Asked once every folder has been looked at: messages to fetch whole. */
  wanted(): Promise<{ place: FolderState["place"]; uids: number[] }[]>;
  each(place: FolderState["place"], m: FetchedMail): Promise<void>;
}

/** How to sign in: a password, or an access token from the account's provider. */
export type MailAuth = { password: string } | { accessToken: string };

export interface MailTransport {
  /** Throws a `MailProblem` unless both servers accept the sign-in. */
  verify(config: MailboxConfig, auth: MailAuth): Promise<void>;
  /** Calls `each` for every new inbox message, oldest first. Never changes anything on the server. */
  receive(config: MailboxConfig, auth: MailAuth, cursor: Cursor, each: (m: FetchedMail, uidValidity: string) => Promise<void>): Promise<void>;
  /** Looks for what has changed in the account's inbox, archive, trash and sent folders. Changes nothing there. */
  look(config: MailboxConfig, auth: MailAuth, watcher: FolderWatcher): Promise<void>;
  /**
   * Makes changes in the account, and returns what went wrong with each, or null. Mail that
   * has been moved elsewhere or deleted there is left be. Nothing is ever deleted for good.
   * With no changes it only checks that they could be made. Safe to repeat.
   */
  change(config: MailboxConfig, auth: MailAuth, changes: AccountChange[]): Promise<(MailProblem | null)[]>;
  send(config: MailboxConfig, auth: MailAuth, envelope: { from: string; to: string[] }, raw: Buffer): Promise<void>;
}

/** A failure worth showing to a person. `permanent` ones aren't tried again. */
export class MailProblem extends Error {
  override name = "MailProblem";
  constructor(
    message: string,
    readonly permanent: boolean,
    /** The server was reached but refused the sign-in. */
    readonly refused = false,
  ) {
    super(message);
  }
}

const FIRST_SYNC_DAYS = 30;
/** The newest this many of them, in one go. */
const FIRST_SYNC_MAX = 5000;
const BATCH = 200;
/** Messages asked about at once. */
const PAGE = 100;
/** The most messages in one folder that are kept in step, newest first. */
const FOLLOWED_MAX = 10_000;
/** 25 MB of files, a third bigger once encoded for mail, and some room. */
const MAX_SOURCE = 36_000_000;
const TIMEOUT = 20_000;

/** Refusals that pass: too many connections or sign-ins, or the provider's own trouble. */
const PASSING = new Set(["UNAVAILABLE", "LIMIT", "INUSE", "SERVERBUG"]);
const needsAppPassword = (said: unknown) => /app(?:lication)?[- ]specific password|app password/i.test(String(said));
const APP_PASSWORD = "This account needs an app password instead of its usual one. Make one in the account's security settings.";
const BUSY = (which: string) => `The ${which} mail server is turning sign-ins away for now, usually because there were too many. It will be tried again.`;

/** Providers that put mail sent over SMTP in Sent themselves, sometimes a moment later, so a copy from here would be a second one. */
const FILES_SENT_ITSELF = new Set(["smtp.gmail.com", "smtp.googlemail.com", "smtp.office365.com", "smtp-mail.outlook.com"]);

export interface TransportOptions {
  /** For tests against a server on this machine: accepts any certificate and plain connections. */
  insecure?: boolean;
}

export function createMailTransport({ insecure = false }: TransportOptions = {}): MailTransport {
  const tls = insecure ? { rejectUnauthorized: false } : {};

  async function imap<T>(config: MailboxConfig, auth: MailAuth, run: (c: ImapFlow) => Promise<T>): Promise<T> {
    const c = new ImapFlow({
      host: config.imap.host,
      port: config.imap.port,
      secure: config.imap.secure,
      ...(config.imap.secure || insecure ? {} : { doSTARTTLS: true }),
      auth: "password" in auth ? { user: config.user, pass: auth.password } : { user: config.user, accessToken: auth.accessToken },
      logger: false,
      tls,
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: 60_000,
    });
    // Without a listener, a dropped connection would end the process.
    c.on("error", () => {});
    try {
      await c.connect();
    } catch (e) {
      c.close();
      const { authenticationFailed, serverResponseCode, responseText } = e as { authenticationFailed?: boolean; serverResponseCode?: string; responseText?: string };
      if (authenticationFailed && (PASSING.has(String(serverResponseCode).toUpperCase()) || /too many/i.test(responseText ?? ""))) throw new MailProblem(BUSY("incoming"), false);
      if (authenticationFailed && needsAppPassword(responseText)) throw new MailProblem(APP_PASSWORD, true, true);
      if (authenticationFailed) throw new MailProblem("The incoming mail server didn't accept that sign-in.", true, true);
      throw new MailProblem("Couldn't make a secure connection to the incoming mail server.", false);
    }
    try {
      return await run(c);
    } finally {
      await c.logout().catch(() => c.close());
    }
  }

  async function alreadyIn(c: ImapFlow, path: string, raw: Buffer): Promise<boolean> {
    const id = /^Message-ID:\s*(<[^>\r\n]+>)/im.exec(raw.subarray(0, 20_000).toString("latin1").split("\r\n\r\n")[0]!)?.[1];
    if (!id) return false;
    const lock = await c.getMailboxLock(path, { readOnly: true });
    try {
      return ((await c.search({ header: { "message-id": id } }, { uid: true })) || []).length > 0;
    } finally {
      lock.release();
    }
  }

  const bare = (id = "") => id.trim().replace(/^<|>$/g, "");

  /** The messages with this ID in the open folder. Servers may match part of an ID, so each is checked. */
  async function uidsOf(c: ImapFlow, id: string): Promise<number[]> {
    if (c.mailbox && !c.mailbox.exists) return [];
    const uids = await c.search({ header: { "message-id": id } }, { uid: true });
    // Refused, which isn't the same as nothing found.
    if (!uids) throw new MailProblem("The mail server refused to look for a message.", false);
    if (!uids.length) return [];
    return (await c.fetchAll(uids, { envelope: true }, { uid: true })).filter((m) => bare(m.envelope?.messageId) === bare(id)).map((m) => m.uid);
  }

  /** Fetches messages in the open folder whole, one at a time. */
  async function whole(c: ImapFlow, uids: number[], each: (m: FetchedMail) => Promise<void>): Promise<void> {
    let infos = new Map<number, FetchMessageObject>();
    for (const [i, uid] of uids.entries()) {
      if (i % PAGE === 0) infos = new Map((await c.fetchAll(uids.slice(i, i + PAGE), { size: true, envelope: true, internalDate: true }, { uid: true })).map((m) => [m.uid, m]));
      const info = infos.get(uid);
      // Moved or deleted since.
      if (!info) continue;
      const small = (info.size ?? 0) <= MAX_SOURCE;
      const full = small ? await c.fetchOne(String(uid), { source: true }, { uid: true }) : null;
      const env = info.envelope;
      await each({
        uid,
        source: full ? (full.source ?? null) : null,
        envelope: { from: env?.from?.[0]?.address ?? "", subject: env?.subject ?? "", messageId: env?.messageId ?? "", date: new Date(info.internalDate ?? env?.date ?? Date.now()) },
      });
    }
  }

  /** What has changed in the open folder since `before`. Null if nothing has. */
  async function newsOf(c: ImapFlow, place: FolderState["place"], before: FolderState | undefined, w: FolderWatcher, cut: { now: boolean }): Promise<FolderNews | null> {
    const box = c.mailbox;
    if (!box) throw new MailProblem("The mail server didn't open a folder.", false);
    const uidValidity = String(box.uidValidity);
    const modseq = box.highestModseq && !box.noModseq ? String(box.highestModseq) : null;
    const key = modseq && `${box.uidNext}:${box.exists}:${modseq}`;
    const fresh = !before || before.path !== box.path || before.uidValidity !== uidValidity;
    if (!fresh && key && key === before.key) return null;
    const search = async (query: object): Promise<number[]> => {
      if (!box.exists) return [];
      const unclear = () => new MailProblem("The mail server didn't say everything that's in a folder.", false);
      // A search that failed, or that only gave part of its answer, mustn't look like mail that was taken out.
      const found = await c.search(query, { uid: true, strict: !fresh }).catch((e: { code?: string }) => {
        throw e.code === "InvalidSearchResponse" ? unclear() : e;
      });
      if (!found || (cut.now && !fresh)) throw unclear();
      return found.sort((a, b) => a - b);
    };
    const uids = fresh ? (await search({ since: w.since })).slice(-FOLLOWED_MAX) : (await search({ uid: `${before.firstUid}:*` })).filter((u) => u >= before.firstUid);
    const firstUid = fresh ? (uids[0] ?? box.uidNext) : before.firstUid;
    const known = new Set(fresh ? [] : await w.known(place));
    const flagsOf = (m: FetchMessageObject) => ({ uid: m.uid, seen: m.flags?.has("\\Seen") ?? false, flagged: m.flags?.has("\\Flagged") ?? false });
    const added: FolderCopy[] = [];
    const unknown = uids.filter((u) => !known.has(u));
    for (let i = 0; i < unknown.length; i += PAGE)
      for (const m of await c.fetchAll(unknown.slice(i, i + PAGE), { envelope: true, flags: true, internalDate: true }, { uid: true })) {
        const id = bare(m.envelope?.messageId);
        added.push({ ...flagsOf(m), messageId: id ? `<${id}>` : null, draft: m.flags?.has("\\Draft") ?? false, arrivedAt: new Date(m.internalDate ?? Date.now()) });
      }
    const there = new Set(uids);
    // With a modseq the server only sends the flags that changed. Without one, all of them.
    const changed = known.size && uids.length ? (await c.fetchAll(`${firstUid}:*`, { flags: true }, { uid: true, ...(modseq && before?.modseq ? { changedSince: BigInt(before.modseq) } : {}) })).filter((m) => known.has(m.uid)).map(flagsOf) : [];
    return { state: { place, path: box.path, uidValidity, firstUid, key, modseq }, fresh, added, changed, gone: [...known].filter((u) => !there.has(u)) };
  }

  /** The account's folders. One that isn't there is made when something first has to go in it. */
  async function foldersOf(c: ImapFlow) {
    const list = await c.list();
    const use = (flag: string) => list.find((f) => f.specialUse === flag && !f.flags.has("\\Noselect"))?.path;
    // Gmail has no archive folder: out of the inbox, mail is only in All Mail. Moving it there does that.
    const all = c.capabilities.has("X-GM-EXT-1") ? use("\\All") : undefined;
    const paths: Record<Place, string | undefined> = { inbox: "INBOX", archive: all ?? use("\\Archive") ?? list.find((f) => /^(?:INBOX[./])?archives?$/i.test(f.path))?.path, trash: use("\\Trash") ?? list.find((f) => /^(?:INBOX[./])?(?:trash|deleted (?:items|messages))$/i.test(f.path))?.path };
    return {
      paths,
      all,
      sent: use("\\Sent"),
      async make(place: Place): Promise<string> {
        const path = paths[place];
        if (path) return path;
        const made = await c.mailboxCreate(place === "archive" ? "Archive" : "Trash");
        await c.mailboxSubscribe(made.path).catch(() => {});
        return (paths[place] = made.path);
      },
    };
  }

  const smtp = (config: MailboxConfig, auth: MailAuth) =>
    nodemailer.createTransport({
      host: config.smtp.host,
      port: config.smtp.port,
      secure: config.smtp.secure,
      requireTLS: !config.smtp.secure && !insecure,
      auth: "password" in auth ? { user: config.user, pass: auth.password } : { type: "OAuth2", user: config.user, accessToken: auth.accessToken },
      tls,
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: 60_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });

  function smtpProblem(e: unknown): MailProblem {
    const { code, responseCode, response } = e as { code?: string; responseCode?: number; response?: string };
    if (code === "EAUTH" && responseCode && responseCode >= 400 && responseCode < 500) return new MailProblem(BUSY("outgoing"), false);
    if (code === "EAUTH" && needsAppPassword(response)) return new MailProblem(APP_PASSWORD, true, true);
    if (code === "EAUTH" || code === "EOAUTH2") return new MailProblem("The outgoing mail server didn't accept that sign-in.", true, true);
    if (responseCode && responseCode >= 500) return new MailProblem(`The outgoing mail server refused the message: ${String(response).slice(0, 300)}`, true);
    if (responseCode && responseCode >= 400) return new MailProblem(`The outgoing mail server can't take the message now: ${String(response).slice(0, 300)}`, false);
    return new MailProblem("Couldn't reach the outgoing mail server.", false);
  }

  return {
    async verify(config, auth) {
      await imap(config, auth, async () => {});
      const t = smtp(config, auth);
      try {
        await t.verify();
      } catch (e) {
        throw smtpProblem(e);
      } finally {
        t.close();
      }
    },

    receive: (config, auth, cursor, each) =>
      imap(config, auth, async (c) => {
        const lock = await c.getMailboxLock("INBOX", { readOnly: true });
        try {
          const box = c.mailbox;
          if (!box) return;
          const validity = String(box.uidValidity);
          // The server renumbered its messages: start over. Known messages are recognised by Message-ID.
          const last = validity === cursor.uidValidity ? cursor.lastUid : 0;
          const query = last ? { uid: `${last + 1}:*` } : { since: new Date(Date.now() - FIRST_SYNC_DAYS * 86_400_000) };
          const found = (await c.search(query, { uid: true })) || [];
          // "n:*" always matches the newest message, even when it isn't new.
          const uids = found.filter((u) => u > last).sort((a, b) => a - b);
          const wanted = last ? uids.slice(0, BATCH) : uids.slice(-FIRST_SYNC_MAX);
          await whole(c, wanted, (m) => each(m, validity));
        } finally {
          lock.release();
        }
      }),

    look: (config, auth, w) =>
      imap(config, auth, async (c) => {
        // Some servers only do so many messages at a time, and leave out the rest.
        const cut = { now: false };
        c.on("messageLimit", () => void (cut.now = true));
        const { paths, sent } = await foldersOf(c);
        // The inbox last, so that mail arriving meanwhile isn't taken for mail that was filed straight away.
        const places: [FolderState["place"], string | undefined][] = [["sent", sent], ["archive", paths.archive], ["trash", paths.trash], ["inbox", paths.inbox]];
        const open = async <R>(path: string, run: () => Promise<R>): Promise<R> => {
          const lock = await c.getMailboxLock(path, { readOnly: true });
          try {
            return await run();
          } finally {
            lock.release();
          }
        };
        for (const [place, path] of places) {
          cut.now = false;
          const before = w.folders.find((f) => f.place === place);
          if (!path) {
            if (before) await w.found(place, null);
            continue;
          }
          const news = await open(path, () => newsOf(c, place, before, w, cut));
          if (news) await w.found(place, news);
        }
        for (const { place, uids } of await w.wanted()) {
          const path = places.find(([p]) => p === place)?.[1];
          if (path && uids.length) await open(path, () => whole(c, uids, (m) => w.each(place, m)));
        }
      }),

    change: (config, auth, changes) =>
      imap(config, auth, async (c) => {
        // Without either, taking a message out of a folder would also erase whatever else is marked as deleted there.
        if (!c.capabilities.has("MOVE") && !c.capabilities.has("UIDPLUS")) throw new MailProblem("This account's mail server can't move single messages safely, so changes can't be made there.", true);
        const { paths, all, make } = await foldersOf(c);
        const problems: (MailProblem | null)[] = changes.map(() => null);
        const refused = () => new MailProblem("The mail server refused the change.", false);
        /** Runs `run` for each change that concerns a folder, with it open. */
        const inFolder = async (path: string | undefined, which: (x: AccountChange) => boolean, run: (x: AccountChange) => Promise<unknown>) => {
          if (!path || !changes.some((x, i) => !problems[i] && which(x))) return;
          const lock = await c.getMailboxLock(path);
          try {
            for (const [i, x] of changes.entries()) {
              if (problems[i] || !which(x)) continue;
              try {
                if ((await run(x)) === false) problems[i] = refused();
              } catch (e) {
                // Without a connection the rest can't be done either.
                if (!c.usable) throw e;
                problems[i] = refused();
              }
            }
          } finally {
            lock.release();
          }
        };
        try {
          // Flags first, while everything is where it was.
          for (const path of new Set([paths.inbox, paths.archive, paths.trash]))
            await inFolder(
              path,
              (x) => x.seen !== undefined || x.flagged !== undefined,
              async (x) => {
                for (const [i, id] of x.ids.entries()) {
                  const newest = i === x.ids.length - 1;
                  const add = [...(x.seen ? ["\\Seen"] : []), ...(x.flagged && newest ? ["\\Flagged"] : [])];
                  const remove = [...(x.seen === false && newest ? ["\\Seen"] : []), ...(x.flagged === false ? ["\\Flagged"] : [])];
                  if (!add.length && !remove.length) continue;
                  const uids = await uidsOf(c, id);
                  if (!uids.length) continue;
                  if (add.length && !(await c.messageFlagsAdd(uids, add, { uid: true }))) return false;
                  if (remove.length && !(await c.messageFlagsRemove(uids, remove, { uid: true }))) return false;
                }
              },
            );
          const moves: [from: Place, to: Place, restored: boolean][] = [["inbox", "archive", false], ["archive", "inbox", false], ["inbox", "trash", false], ["archive", "trash", false], ["trash", "inbox", true], ["trash", "archive", true]];
          for (const [from, to, restored] of moves)
            await inFolder(
              paths[from],
              (x) => x.place === to && (!restored || x.restored === true),
              async (x) => {
                for (const id of x.ids) {
                  const uids = await uidsOf(c, id);
                  if (!uids.length) continue;
                  const target = await make(to);
                  // Gmail's All Mail has everything in it: a copy puts mail in the other place, and nothing is to be taken out.
                  const done = paths[from] === all ? await c.messageCopy(uids, target, { uid: true }) : await c.messageMove(uids, target, { uid: true });
                  if (!done) return false;
                }
              },
            );
        } catch (e) {
          if (e instanceof MailProblem) throw e;
          throw new MailProblem("The connection to the mail server was lost while making changes.", false);
        }
        return problems;
      }),

    async send(config, auth, envelope, raw) {
      const t = smtp(config, auth);
      try {
        await t.sendMail({ envelope, raw });
      } catch (e) {
        throw smtpProblem(e);
      } finally {
        t.close();
      }
      if (FILES_SENT_ITSELF.has(config.smtp.host.toLowerCase())) return;
      // Keep a copy in the account's own Sent folder, unless its server has done so. The mail has gone, so a failure here doesn't matter.
      await imap(config, auth, async (c) => {
        const sent = (await c.list()).find((f) => f.specialUse === "\\Sent");
        if (!sent || (await alreadyIn(c, sent.path, raw))) return;
        await c.append(sent.path, raw, ["\\Seen"]);
      }).catch(() => {});
    },
  };
}
