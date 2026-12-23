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

/** How to sign in: a password, or an access token from the account's provider. */
export type MailAuth = { password: string } | { accessToken: string };

export interface MailTransport {
  /** Throws a `MailProblem` unless both servers accept the sign-in. */
  verify(config: MailboxConfig, auth: MailAuth): Promise<void>;
  /** Calls `each` for every new inbox message, oldest first. Never changes anything on the server. */
  receive(config: MailboxConfig, auth: MailAuth, cursor: Cursor, each: (m: FetchedMail, uidValidity: string) => Promise<void>): Promise<void>;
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
          let infos = new Map<number, FetchMessageObject>();
          for (const [i, uid] of wanted.entries()) {
            if (i % PAGE === 0) infos = new Map((await c.fetchAll(wanted.slice(i, i + PAGE), { size: true, envelope: true, internalDate: true }, { uid: true })).map((m) => [m.uid, m]));
            const info = infos.get(uid);
            // Moved or deleted since.
            if (!info) continue;
            const small = (info.size ?? 0) <= MAX_SOURCE;
            const full = small ? await c.fetchOne(String(uid), { source: true }, { uid: true }) : null;
            const env = info.envelope;
            await each(
              {
                uid,
                source: full ? (full.source ?? null) : null,
                envelope: { from: env?.from?.[0]?.address ?? "", subject: env?.subject ?? "", messageId: env?.messageId ?? "", date: new Date(info.internalDate ?? env?.date ?? Date.now()) },
              },
              validity,
            );
          }
        } finally {
          lock.release();
        }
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
