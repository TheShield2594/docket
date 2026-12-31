import "server-only";
import { AccountError, authFromEnv, SESSION_COOKIE, type PeopleAuth, type Session, type Workspace } from "@platform/auth";
import { createBilling, limitsFromEnv, type Billing } from "@platform/billing";
import { ModuleRegistry } from "@platform/core";
import { connect, type DbHandle } from "@platform/db";
import { docketModule } from "@platform/docket/module";
import {
  createFormService,
  createInboxService,
  createOutbox,
  createResponseService,
  createSharedLimits,
  createUploadService,
  createBlocks,
  createLogos,
  createStats,
  createWebhooks,
  type Blocks,
  type Logos,
  type Stats,
  targetRulesFromEnv,
  type Webhooks,
  answerColumns,
  InboxError,
  spam,
  summarise,
  type FormService,
  type InboxService,
  type Outbox,
  type ResponseService,
  type UploadService,
} from "@platform/docket/server";
import { createModel } from "@platform/llm";
import { mailFromEnv, type PlatformMail } from "@platform/mail";
import { storageFromEnv, type Storage } from "@platform/storage";
import { teamModules } from "@platform/team/modules";
import { callServerFromEnv, createLiveBus, createMailTransport, createSecretBox, createTeam, oauthFromEnv, pushFromEnv, type LiveBus, type Team } from "@platform/team/server";
import { cookies, headers } from "next/headers";
import { clientIp } from "./client-ip";

/**
 * The platform's services for this process. Each is a stand-in (see
 * packages/platform-*) until the real platform exists.
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} isn't set. Copy .env.example to .env.local and fill it in.`);
  return value;
}

const g = globalThis as typeof globalThis & { __platformDb?: DbHandle; __platformLive?: LiveBus; __platformAuth?: ReturnType<typeof authFromEnv> };

/** One connection pool per process, kept across dev hot reloads. */
function database(): DbHandle {
  return (g.__platformDb ??= connect({ url: required("DATABASE_URL") }));
}
export const db = (): DbHandle["db"] => database().db;

/** Live events for open pages. Holds one of the pool's connections. */
export const live = (): LiveBus => (g.__platformLive ??= createLiveBus(database()));

export const modules = [...teamModules, docketModule].reduce((r, m) => r.register(m), new ModuleRegistry());

/** One per process, so that a new password is known everywhere in it at once. */
export const auth = () => (g.__platformAuth ??= authFromEnv(process.env));
/** Where people have accounts of their own, or null with the development stand-in. */
export const accounts = (): PeopleAuth | null => {
  const a = auth();
  return "hasPeople" in a ? a : null;
};
/** The same, for changing one. */
export function mustHaveAccounts(): PeopleAuth {
  const a = accounts();
  if (!a) throw new AccountError("Accounts can't be changed with the development sign-in. Set PLATFORM_PEOPLE_FILE: see .env.example.");
  return a;
}

let billingInstance: Billing | undefined;
export const billing = (): Billing => (billingInstance ??= createBilling({ db: db(), limits: unlessWrong("Plan limits are", () => limitsFromEnv(process.env)) ?? {} }));

/** The signed-in person, or null. */
export async function currentSession(): Promise<Session | null> {
  const jar = await cookies();
  return auth().sessionFromCookie(jar.get(SESSION_COOKIE)?.value);
}
/** Someone who has to turn on two-step sign-in before they're signed in for anything else. */
export async function heldSession(): Promise<Session | null> {
  const jar = await cookies();
  return accounts()?.heldUp(jar.get(SESSION_COOKIE)?.value) ?? null;
}
/** What the workspace is called, and looks like. */
/** The apps someone chose for their menu, or undefined for all of them. */
export const chosenApps = (session: Session): string[] | undefined => accounts()?.prefs(session).apps;
export const workspace = (): Workspace => accounts()?.workspace() ?? {};

let formService: FormService | undefined;
export function formsService(): FormService {
  formService ??= createFormService({ db: db(), auth: auth() });
  return formService;
}

let storageInstance: Storage | undefined;
export function storage(): Storage {
  storageInstance ??= storageFromEnv(process.env);
  return storageInstance;
}

let uploadService: UploadService | undefined;
export function uploads(): UploadService {
  uploadService ??= createUploadService({ db: db(), storage: storage(), billing: billing(), outbox: docketMail() ?? undefined });
  return uploadService;
}

let responseService: ResponseService | undefined;
export function responses(): ResponseService {
  responseService ??= createResponseService({ db: db(), billing: billing(), outbox: docketMail() ?? undefined });
  return responseService;
}

/** Wrong settings for something optional mustn't stop the rest of the site. The worker refuses to start with them. */
function unlessWrong<T>(what: string, read: () => T): T | null {
  try {
    return read();
  } catch (e) {
    console.error(`${what} off: ${(e as Error).message}`);
    return null;
  }
}
let platformMailInstance: PlatformMail | null | undefined;
/** The platform's own mail, or null when it sends none. */
export const platformMail = (): PlatformMail | null => (platformMailInstance === undefined ? (platformMailInstance = unlessWrong("Mail is", () => mailFromEnv(process.env))) : platformMailInstance);

let docketMailInstance: Outbox | null | undefined;
/** Mail about form responses, or null when the platform sends none. */
export function docketMail(): Outbox | null {
  if (docketMailInstance === undefined) {
    const mail = platformMail();
    docketMailInstance =
      mail &&
      createOutbox({
        db: db(),
        auth: auth(),
        mail,
        storage: storage(),
        baseUrl: required("APP_URL"),
        secret: required("MAIL_SECRET"),
        allowReceipt: async (address) => (await spamGuard.receipts.hit(spam.visitorKey(spamGuard.secret(), "receipt", address), 5)).allowed,
      });
  }
  return docketMailInstance;
}

let inboxService: InboxService | undefined;
export function inbox(): InboxService {
  inboxService ??= createInboxService({ db: db(), auth: auth() });
  return inboxService;
}

let blocksInstance: Blocks | undefined;
export function blocks(): Blocks {
  blocksInstance ??= createBlocks({ db: db(), auth: auth() });
  return blocksInstance;
}

let logosInstance: Logos | undefined;
export function logos(): Logos {
  logosInstance ??= createLogos({ db: db(), auth: auth(), storage: storage() });
  return logosInstance;
}

let statsInstance: Stats | undefined;
export function stats(): Stats {
  statsInstance ??= createStats({ db: db(), auth: auth() });
  return statsInstance;
}

let webhooksInstance: Webhooks | undefined;
export function webhooks(): Webhooks {
  webhooksInstance ??= createWebhooks({ db: db(), auth: auth(), secrets: createSecretBox(required("MAIL_SECRET")), rules: targetRulesFromEnv(process.env) });
  return webhooksInstance;
}

let teamInstance: Team | undefined;
/** Mail, tasks, notes, files, chat, calendar, contacts and the inbox. */
export function team(): Team {
  teamInstance ??= createTeam({
    db: db(),
    auth: auth(),
    billing: billing(),
    mail: { storage: storage(), secrets: createSecretBox(required("MAIL_SECRET")), transport: createMailTransport(), oauth: oauthFromEnv(process.env) },
    calendars: oauthFromEnv(process.env, "calendar"),
    calls: callServerFromEnv(process.env),
    // Makes a connection only when asked to, which is only while an admin has the assistant turned on.
    model: createModel,
    previews: process.env.LINK_PREVIEWS === "off" ? undefined : { baseUrl: process.env.APP_URL },
    notices: { push: unlessWrong("Notifications to browsers are", () => pushFromEnv(process.env)), mail: platformMail(), baseUrl: process.env.APP_URL, secret: required("MAIL_SECRET") },
    entities: [
      {
        // Docket responses can be linked, mentioned and searched like anything else.
        kind: "response",
        async resolve(_tx, s, ids) {
          const found = await Promise.all(
            ids.map((id) =>
              inbox()
                .get(s, id)
                .catch((e: unknown) => {
                  if (e instanceof InboxError) return null;
                  throw e;
                }),
            ),
          );
          return found.flatMap((r) =>
            r ? [{ kind: "response", id: r.response.id, title: `${summarise(r.form.definition, r.response.data) || r.reference} · ${r.form.title}`, detail: `Response ${r.reference}`, href: `/docket/responses/${r.response.id}`, done: r.response.closedAt !== null }] : [],
          );
        },
        async read(_tx, s, id) {
          const r = await inbox()
            .get(s, id)
            .catch((e: unknown) => {
              if (e instanceof InboxError) return null;
              throw e;
            });
          if (!r) return null;
          const { headers, cells } = answerColumns([r.form.definition], [r.response.data]);
          const said = cells(r.response.data);
          return { text: [`Response ${r.reference} to ${r.form.title}`, ...headers.flatMap((h, i) => (said[i] ? [`${h}: ${said[i]}`] : []))].join("\n") };
        },
        async search(s, q, limit) {
          if (!q) return [];
          const { rows } = await inbox().list(s, { q, group: "all" });
          return rows.slice(0, limit).map((r) => ({ kind: "response", id: r.id, title: `${r.summary || r.reference} · ${r.formTitle}`, detail: `Response ${r.reference}`, href: `/docket/responses/${r.id}`, done: r.closed }));
        },
      },
    ],
  });
  return teamInstance;
}

/** Kept in the database, so that they hold however many servers there are, and after a restart. */
const limits = createSharedLimits({ db });

/** Spam protection: the secret, rate limits and used challenges. */
export const spamGuard = {
  secret: () => required("SPAM_SECRET"),
  submissions: limits.limiter("submissions"),
  saves: limits.limiter("saves"),
  /** Changes to responses that were sent. */
  edits: limits.limiter("edits"),
  uploads: limits.limiter("uploads"),
  /** Counting how far people get. */
  visits: limits.limiter("visits"),
  challenges: limits.limiter("challenges"),
  /** Resume links emailed, by visitor and by address, and receipts by address. */
  links: limits.limiter("links"),
  receipts: limits.limiter("receipts"),
  /** Booking pages: looking, and booking, by visitor and by address. */
  bookings: limits.limiter("bookings"),
  /** What guests of a channel say, by guest. */
  guests: limits.limiter("guests"),
  /** Signing in, by visitor, and by visitor and address. */
  signIns: limits.limiter("signIns"),
  /** Giving a code, or a password again once signed in, by person. */
  proofs: limits.limiter("proofs"),
  /** Asking for a new password, by visitor and by address. */
  forgotten: limits.limiter("forgotten"),
  replay: limits.guard,
};

/**
 * The visitor's address, used only to make a rate-limit key (an HMAC, see
 * spam.visitorKey) and never stored.
 */
export async function visitorIp(): Promise<string> {
  const h = await headers();
  return clientIp(h.get("x-forwarded-for"), process.env.TRUSTED_PROXIES);
}
