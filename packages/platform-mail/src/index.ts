/**
 * @platform/mail: mail the platform itself sends, such as receipts. (People's own
 * mailboxes are a different thing: see `@platform/team`.)
 *
 * Whoever runs the platform chooses how it's sent, or that nothing is. Every
 * feature has to work without it: `mailFromEnv` gives null when it's off.
 *
 * STAND-IN: the development versions write to a folder or the console. The SMTP
 * version is real.
 */
import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

export { esc, link, page, writeNotice } from "./html";

export interface Message {
  to: string;
  subject: string;
  text: string;
  /** Must load nothing from anywhere: no remote images, styles or scripts. */
  html?: string | undefined;
  /** Pictures sent along with it. `html` shows one with `<img src="cid:its-id" …>`. */
  pictures?: { cid: string; mimeType: string; bytes: Uint8Array }[] | undefined;
  replyTo?: string | undefined;
  /** Stays the same when a message is tried again, so mail programs can tell it's the same one. */
  id?: string | undefined;
  /** An address that turns this kind of mail off with one POST (RFC 8058). */
  unsubscribeUrl?: string | undefined;
}

export interface PlatformMail {
  /** Resolves once the message has been taken on for delivery. Rejects with a `MailError`. */
  send(message: Message): Promise<{ id: string }>;
}

/** `invalid`: the message or address is wrong. `refused`: the server won't take it. `unavailable`: worth trying again. */
export type MailErrorCode = "invalid" | "refused" | "unavailable";
export class MailError extends Error {
  override name = "MailError";
  constructor(
    readonly code: MailErrorCode,
    message: string,
  ) {
    super(message);
  }
  get permanent(): boolean {
    return this.code !== "unavailable";
  }
}

const ADDRESS = /^[^\s@<>,;:"()[\]\\]+@[^\s@<>,;:"()[\]\\]+\.[^\s@<>,;:"()[\]\\]+$/;
export const isAddress = (v: string): boolean => v.length <= 254 && ADDRESS.test(v);

/** Anything in HTML that would make a mail program fetch something. */
const REMOTE = /<(?:img|script|link|iframe|object|embed|video|audio|source|picture|svg|style)\b|\b(?:src|srcset|background|poster)\s*=|url\s*\(|@import/i;

/** Throws on a message that couldn't be sent, or would load something from elsewhere when opened. */
export function checkMessage(m: Message): void {
  if (!isAddress(m.to)) throw new MailError("invalid", "That isn't an email address.");
  if (m.replyTo !== undefined && !isAddress(m.replyTo)) throw new MailError("invalid", "The reply address isn't an email address.");
  if (!m.subject.trim() || /[\r\n]/.test(m.subject)) throw new MailError("invalid", "A message needs a subject, on one line.");
  const own = (html: string) => (m.pictures ?? []).reduce((h, p) => h.replaceAll(`<img src="cid:${p.cid}"`, "<p"), html);
  if (m.html !== undefined && REMOTE.test(own(m.html).replace(/>[^<]*</g, "><"))) throw new MailError("invalid", "A message can't load anything when it's opened.");
}

const newMessageId = (from: string) => `${randomUUID()}@${from.split("@")[1]}`;

const asText = (m: Message, from: string, id: string) =>
  [`Message-ID: <${id}>`, `From: ${from}`, `To: ${m.to}`, ...(m.replyTo ? [`Reply-To: ${m.replyTo}`] : []), `Subject: ${m.subject}`, ...(m.unsubscribeUrl ? [`List-Unsubscribe: <${m.unsubscribeUrl}>`] : []), "", m.text, ""].join("\n");

/** Development: prints messages instead of sending them. */
export function createConsoleMail({ from, print = console.log }: { from: string; print?: (text: string) => void }): PlatformMail {
  return {
    async send(m) {
      checkMessage(m);
      const id = m.id ?? newMessageId(from);
      print(`--- mail ---\n${asText(m, from, id)}------------`);
      return { id };
    },
  };
}

/** Development: writes each message to a folder, as text and, if it has any, HTML. */
export function createFolderMail({ from, dir }: { from: string; dir: string }): PlatformMail {
  return {
    async send(m) {
      checkMessage(m);
      const id = m.id ?? newMessageId(from);
      const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 80)}`;
      await mkdir(dir, { recursive: true });
      await writeFile(join(dir, `${name}.txt`), asText(m, from, id), { mode: 0o600 });
      // Pictures go inside it here, so that it can be looked at in a browser.
      const html = (m.pictures ?? []).reduce((h, p) => h.replaceAll(`src="cid:${p.cid}"`, `src="data:${p.mimeType};base64,${Buffer.from(p.bytes).toString("base64")}"`), m.html ?? "");
      if (html) await writeFile(join(dir, `${name}.html`), html, { mode: 0o600 });
      return { id };
    },
  };
}

export interface SmtpOptions {
  /** `docket@example.org`, or `Name <docket@example.org>`. */
  from: string;
  host: string;
  port: number;
  /** TLS from the first byte. Otherwise the connection has to be upgraded to it before anything is sent. */
  secure: boolean;
  user?: string | undefined;
  password?: string | undefined;
  /** For tests: allows a connection without TLS. */
  insecure?: boolean;
}

const TIMEOUT = 20_000;

export function createSmtpMail(o: SmtpOptions): PlatformMail {
  // Loaded only once there's something to send.
  const transport = async () => {
    const { default: nodemailer } = await import("nodemailer");
    return nodemailer.createTransport({
      host: o.host,
      port: o.port,
      secure: o.secure,
      requireTLS: !o.secure && !o.insecure,
      ...(o.user ? { auth: { user: o.user, pass: o.password ?? "" } } : {}),
      ...(o.insecure ? { tls: { rejectUnauthorized: false } } : {}),
      connectionTimeout: TIMEOUT,
      greetingTimeout: TIMEOUT,
      socketTimeout: 60_000,
      disableFileAccess: true,
      disableUrlAccess: true,
    });
  };
  let made: ReturnType<typeof transport> | undefined;
  const address = parseFrom(o.from);
  return {
    async send(m) {
      checkMessage(m);
      const id = m.id ?? newMessageId(address.address);
      try {
        await (await (made ??= transport())).sendMail({
          from: address,
          to: { name: "", address: m.to },
          subject: m.subject,
          text: m.text,
          ...(m.html ? { html: m.html } : {}),
          ...(m.pictures?.length ? { attachments: m.pictures.map((p) => ({ cid: p.cid, filename: `${p.cid}.${p.mimeType.split("/")[1]}`, contentType: p.mimeType, contentDisposition: "inline" as const, content: Buffer.from(p.bytes) })) } : {}),
          ...(m.replyTo ? { replyTo: { name: "", address: m.replyTo } } : {}),
          messageId: `<${id}>`,
          headers: {
            // So out-of-office replies aren't sent back.
            "Auto-Submitted": "auto-generated",
            ...(m.unsubscribeUrl ? { "List-Unsubscribe": `<${m.unsubscribeUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : {}),
          },
        });
      } catch (e) {
        throw problem(e);
      }
      return { id };
    },
  };
}

/** Never repeats what the server said: that can have the address in it, and this is logged and stored. */
function problem(e: unknown): MailError {
  const { code, responseCode } = e as { code?: string; responseCode?: number };
  // Wrong settings are put right by whoever runs this, and the mail should go then.
  if (code === "EAUTH") return new MailError("unavailable", "The mail server didn't accept the sign-in.");
  if (responseCode && responseCode >= 500) return new MailError("refused", `The mail server refused the message (${responseCode}).`);
  if (responseCode) return new MailError("unavailable", `The mail server can't take the message now (${responseCode}).`);
  return new MailError("unavailable", "Couldn't reach the mail server.");
}

function parseFrom(from: string): { name: string; address: string } {
  const m = /^(.*?)\s*<([^<>]+)>$/.exec(from.trim());
  const address = (m ? m[2]! : from).trim();
  if (!isAddress(address)) throw new Error("PLATFORM_MAIL_FROM must be an email address, such as docket@example.org.");
  return { name: (m?.[1] ?? "").replace(/^"|"$/g, "").trim(), address };
}

/** The mail service the environment asks for, or null when it's off, which is unless `PLATFORM_MAIL` says otherwise. */
export function mailFromEnv(env: Record<string, string | undefined>): PlatformMail | null {
  const kind = env.PLATFORM_MAIL?.trim() || "off";
  if (kind === "off") return null;
  const need = (name: string): string => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`${name} must be set when PLATFORM_MAIL is "${kind}".`);
    return value;
  };
  need("APP_URL");
  const from = need("PLATFORM_MAIL_FROM");
  const { address } = parseFrom(from);
  switch (kind) {
    case "console":
      return createConsoleMail({ from: address });
    case "folder":
      return createFolderMail({ from: address, dir: env.PLATFORM_MAIL_DIR?.trim() || "./.data/mail" });
    case "smtp": {
      const port = Number(env.PLATFORM_MAIL_PORT?.trim() || 587);
      if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PLATFORM_MAIL_PORT must be a port number.");
      const user = env.PLATFORM_MAIL_USER?.trim();
      return createSmtpMail({ from, host: need("PLATFORM_MAIL_HOST"), port, secure: port === 465, user, ...(user ? { password: need("PLATFORM_MAIL_PASSWORD") } : {}) });
    }
    default:
      throw new Error(`PLATFORM_MAIL is "${kind}". Use off, console, folder or smtp.`);
  }
}
