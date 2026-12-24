/**
 * Signing in to a mail account or a calendar at its provider (OAuth 2.0, authorisation code
 * with PKCE and `state`), so this platform never sees the password.
 *
 * Nothing a provider answers is ever put in an error or a log: an answer can
 * hold tokens. Only the short `error` code is read, to choose our own wording.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { MailboxConfig, OAuthProviderId } from "../db/schema";
import { MailProblem } from "./transport";

interface Provider {
  name: string;
  authorize: string;
  token: string;
  scope: string;
  /** Extra sign-in parameters, to be given a refresh token every time. */
  params: Record<string, string>;
  servers: Pick<MailboxConfig, "imap" | "smtp">;
}

export interface OAuthClient {
  clientId: string;
  clientSecret?: string | undefined;
  /** Microsoft only: `common`, `organizations`, `consumers` or a directory ID. */
  tenant?: string | undefined;
}
export interface OAuthOptions {
  /** Where providers send people back to: `https://<this platform>/api/mail/oauth/callback`, or `/api/calendar/…` for calendars. */
  redirectUri: string;
  clients: Partial<Record<OAuthProviderId, OAuthClient>>;
  /** For tests. */
  fetch?: typeof fetch;
}

export interface Tokens {
  accessToken: string;
  expiresAt: Date;
  /** Left out when the provider wants the current one kept. */
  refreshToken?: string | undefined;
}
export interface SignIn extends Tokens {
  refreshToken: string;
  /** The account's address, which is also its user name for IMAP and SMTP. */
  address: string;
}

/** The provider no longer honours the sign-in. Only the person can put that right. */
export class SignedOut extends Error {
  override name = "SignedOut";
}

const TIMEOUT = 20_000;
const TENANT = /^[a-z0-9.-]{1,100}$/i;

/** What someone is signing in for. Each asks for no more than it needs. */
export type OAuthPurpose = "mail" | "calendar";

function provider(id: OAuthProviderId, client: OAuthClient, purpose: OAuthPurpose): Provider {
  const calendar = purpose === "calendar";
  if (id === "google")
    return {
      name: "Google",
      authorize: "https://accounts.google.com/o/oauth2/v2/auth",
      token: "https://oauth2.googleapis.com/token",
      scope: `openid email ${calendar ? "https://www.googleapis.com/auth/calendar.events https://www.googleapis.com/auth/calendar.calendarlist.readonly" : "https://mail.google.com/"}`,
      params: { access_type: "offline", prompt: "consent" },
      servers: { imap: { host: "imap.gmail.com", port: 993, secure: true }, smtp: { host: "smtp.gmail.com", port: 465, secure: true } },
    };
  const tenant = client.tenant || "common";
  if (!TENANT.test(tenant)) throw new Error("MAIL_MICROSOFT_TENANT isn't a tenant name or ID.");
  const base = `https://login.microsoftonline.com/${tenant}/oauth2/v2.0`;
  return {
    name: "Microsoft",
    authorize: `${base}/authorize`,
    token: `${base}/token`,
    scope: `openid email profile offline_access ${calendar ? "https://graph.microsoft.com/Calendars.ReadWrite" : "https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send"}`,
    params: { prompt: "select_account" },
    servers: { imap: { host: "outlook.office365.com", port: 993, secure: true }, smtp: { host: "smtp.office365.com", port: 587, secure: false } },
  };
}

/**
 * Reads the providers whoever runs the server has set up. Calendars are offered
 * only when `CALENDAR_PROVIDERS` names them, as the app at the provider needs
 * another permission and address for it.
 */
export function oauthFromEnv(env: Record<string, string | undefined>, purpose: OAuthPurpose = "mail"): OAuthOptions | undefined {
  const clients: OAuthOptions["clients"] = {};
  if (env.MAIL_GOOGLE_CLIENT_ID) clients.google = { clientId: env.MAIL_GOOGLE_CLIENT_ID, clientSecret: env.MAIL_GOOGLE_CLIENT_SECRET };
  if (env.MAIL_MICROSOFT_CLIENT_ID) clients.microsoft = { clientId: env.MAIL_MICROSOFT_CLIENT_ID, clientSecret: env.MAIL_MICROSOFT_CLIENT_SECRET, tenant: env.MAIL_MICROSOFT_TENANT };
  if (purpose === "calendar") {
    const wanted = (env.CALENDAR_PROVIDERS ?? "").split(",").map((x) => x.trim().toLowerCase()).filter(Boolean);
    for (const id of wanted) if (!(id in clients)) throw new Error(`CALENDAR_PROVIDERS names "${id}", which has no client ID set. It can be google, microsoft or both.`);
    for (const id of Object.keys(clients) as OAuthProviderId[]) if (!wanted.includes(id)) delete clients[id];
  }
  if (!Object.keys(clients).length) return undefined;
  if (!env.APP_URL) throw new Error("APP_URL must be set for people to sign in to Google or Microsoft.");
  return { redirectUri: new URL(`/api/${purpose}/oauth/callback`, env.APP_URL).toString(), clients };
}

const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createOAuth({ redirectUri, clients, fetch: send = fetch }: OAuthOptions, purpose: OAuthPurpose = "mail") {
  const providers = new Map((Object.entries(clients) as [OAuthProviderId, OAuthClient][]).map(([id, client]) => [id, { client, ...provider(id, client, purpose) }]));

  function must(id: OAuthProviderId) {
    const p = providers.get(id);
    if (!p) throw new MailProblem("Signing in to this kind of account isn't set up on this server any more.", true);
    return p;
  }

  async function ask(id: OAuthProviderId, fields: Record<string, string>): Promise<Record<string, unknown>> {
    const p = must(id);
    let status: number;
    let answer: Record<string, unknown>;
    try {
      const res = await send(p.token, {
        method: "POST",
        headers: { Accept: "application/json", "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: p.client.clientId, ...(p.client.clientSecret ? { client_secret: p.client.clientSecret } : {}), ...fields }),
        redirect: "error",
        signal: AbortSignal.timeout(TIMEOUT),
      });
      status = res.status;
      answer = (await res.json()) as Record<string, unknown>;
    } catch {
      throw new MailProblem(`Couldn't reach ${p.name} to sign in.`, false);
    }
    if (status === 200 && answer && typeof answer === "object") return answer;
    const code = String(answer?.error ?? "");
    if (["invalid_grant", "interaction_required", "consent_required", "login_required"].includes(code)) throw new SignedOut(p.name);
    if (["invalid_client", "unauthorized_client", "invalid_scope", "redirect_uri_mismatch"].includes(code)) throw new MailProblem(`${p.name} doesn't accept this server's sign-in details. Tell whoever runs the server.`, false);
    throw new MailProblem(`${p.name} couldn't complete the sign-in.`, false);
  }

  function tokens(id: OAuthProviderId, a: Record<string, unknown>): Tokens {
    const seconds = Number(a.expires_in);
    if (typeof a.access_token !== "string" || !a.access_token) throw new MailProblem(`${must(id).name} couldn't complete the sign-in.`, false);
    return {
      accessToken: a.access_token,
      expiresAt: new Date(Date.now() + (Number.isFinite(seconds) && seconds > 0 ? seconds : 3600) * 1000),
      refreshToken: typeof a.refresh_token === "string" && a.refresh_token ? a.refresh_token : undefined,
    };
  }

  return {
    list: () => [...providers].map(([id, p]) => ({ id, name: p.name })),
    nameOf: (id: OAuthProviderId) => must(id).name,
    servers: (id: OAuthProviderId) => must(id).servers,

    /** The page to send someone to, and what to keep until they come back. */
    start(id: OAuthProviderId, hint?: string): { url: string; state: string; verifier: string } {
      const p = must(id);
      const state = randomBytes(32).toString("base64url");
      const verifier = randomBytes(32).toString("base64url");
      const url = new URL(p.authorize);
      url.search = new URLSearchParams({
        client_id: p.client.clientId,
        redirect_uri: redirectUri,
        response_type: "code",
        response_mode: "query",
        scope: p.scope,
        state,
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
        code_challenge_method: "S256",
        ...p.params,
        ...(hint ? { login_hint: hint } : {}),
      }).toString();
      return { url: url.toString(), state, verifier };
    },
    sameState: same,

    async exchange(id: OAuthProviderId, code: string, verifier: string): Promise<SignIn> {
      const p = must(id);
      const a = await ask(id, { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: verifier });
      const t = tokens(id, a);
      if (!t.refreshToken) throw new MailProblem(`${p.name} didn't allow access to stay connected. Try again, and accept everything it asks for.`, true);
      // The ID token came straight from the provider over TLS, so its signature adds nothing (OpenID Connect Core, 3.1.3.7).
      let claims: Record<string, unknown> = {};
      try {
        claims = JSON.parse(Buffer.from(String(a.id_token).split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
      } catch {
        // No usable claims: refused just below.
      }
      // Microsoft's sign-in name is what its mail servers know the account by, but it can also be a phone number.
      const address = id === "microsoft" && /^[^\s@]+@[^\s@]+$/.test(String(claims.preferred_username)) ? claims.preferred_username : claims.email;
      if (claims.aud !== p.client.clientId || typeof address !== "string") throw new MailProblem(`${p.name} didn't say which address was signed in.`, true);
      return { ...t, refreshToken: t.refreshToken, address: address.toLowerCase() };
    },

    /** Throws `SignedOut` if the person has to sign in again. */
    async refresh(id: OAuthProviderId, refreshToken: string): Promise<Tokens> {
      return tokens(id, await ask(id, { grant_type: "refresh_token", refresh_token: refreshToken }));
    },
  };
}
export type OAuth = ReturnType<typeof createOAuth>;
