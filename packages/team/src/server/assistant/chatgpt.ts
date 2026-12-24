/**
 * Using a person's own ChatGPT plan, by OpenAI's documented sign-in for apps
 * people run themselves (developers.openai.com/siwc/token-sharing-open-source).
 *
 * One person's plan only ever answers that person's questions. OpenAI sends
 * people back to 127.0.0.1, which is their own computer and not this server, so
 * they copy the address they end up at and paste it here.
 *
 * Nothing OpenAI answers is put in an error or a log: it can hold tokens.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Session } from "@platform/auth";
import type { Database } from "@platform/db";
import { and, eq } from "drizzle-orm";
import { TeamError } from "../core";
import { assistantAccounts as accounts } from "../db/schema";
import type { SecretBox } from "../mail/secret";

const ISSUER = "https://auth.openai.com";
const AUTHORIZE = `${ISSUER}/api/accounts/authorize`;
const TOKEN = `${ISSUER}/api/accounts/oauth/token`;
const REVOKE = `${ISSUER}/api/accounts/oauth/revoke`;
const RESOURCE = "https://api.openai.com/v1";
const REDIRECT = "http://127.0.0.1:1455/auth/callback";
/** Stands for "register a new one". What comes back is the ID to use. */
const NEW_CLIENT = "dynamic_agent_client";
const USE_PLAN = "chatgpt.tokens.use.direct";
const SCOPE = `openid profile email offline_access resource.invoke ${USE_PLAN}`;
/** These mean the sign-in is over, and only the person can start another. */
const OVER = ["invalid_grant", "invalid_refresh_token", "token_expired", "refresh_token_expired", "refresh_token_invalidated", "refresh_token_reused"];
const TIMEOUT = 20_000;
/** Renewed this long before it runs out: longer than one request may take. */
const EARLY = 6 * 60_000;
export const CHATGPT_MINUTES = 15;

interface Ticket {
  userId: string;
  workspaceId: string;
  hostId: string;
  /** Set when signing in again to an account that's been here before. */
  clientId?: string | undefined;
  subject?: string | undefined;
  state: string;
  nonce: string;
  verifier: string;
  expires: number;
}
interface Kept {
  access: string;
  refresh: string;
}

const random = () => randomBytes(32).toString("base64url");
const same = (a: string, b: string) => {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && timingSafeEqual(x, y);
};

export function createChatGpt(db: Database, secrets: SecretBox, send: typeof fetch = fetch) {
  const own = (s: Session) => and(eq(accounts.workspaceId, s.workspaceId), eq(accounts.userId, s.user.id));
  const context = (s: Session) => `assistant-account/${s.workspaceId}/${s.user.id}`;
  const connectFirst = () => new TeamError("invalid", "Connect your ChatGPT account on the Assistant page first.");

  async function ask(url: string, fields: Record<string, string>): Promise<{ status: number; answer: Record<string, unknown> }> {
    try {
      const res = await send(url, { method: "POST", headers: { accept: "application/json" }, body: new URLSearchParams(fields), redirect: "error", signal: AbortSignal.timeout(TIMEOUT) });
      const answer: unknown = await res.json().catch(() => null);
      return { status: res.status, answer: answer && typeof answer === "object" ? (answer as Record<string, unknown>) : {} };
    } catch {
      throw new TeamError("invalid", "Couldn't reach OpenAI. Try again in a few minutes.");
    }
  }

  function tokens(s: Session, a: Record<string, unknown>): { secret: string; expiresAt: Date; access: string } | null {
    if (typeof a.access_token !== "string" || typeof a.refresh_token !== "string" || !a.access_token || !a.refresh_token) return null;
    const seconds = Number(a.expires_in);
    const kept: Kept = { access: a.access_token, refresh: a.refresh_token };
    return { secret: secrets.seal(JSON.stringify(kept), context(s)), expiresAt: new Date(Date.now() + (seconds > 0 ? seconds : 3600) * 1000), access: kept.access };
  }

  return {
    /** The account this person has here, whether or not it's connected now. */
    async account(s: Session): Promise<{ email: string; connected: boolean } | null> {
      const [row] = await db.select().from(accounts).where(own(s));
      return row ? { email: row.email, connected: row.secret !== null } : null;
    },

    /** The page to send the person to, and what to keep in their browser until they come back. `another` starts afresh with a different account. */
    async start(s: Session, another = false): Promise<{ url: string; ticket: string }> {
      const [row] = await db.select().from(accounts).where(own(s));
      const known = another ? undefined : row;
      const [anyone] = row ? [row] : await db.select({ hostId: accounts.hostId }).from(accounts).limit(1);
      const t: Ticket = {
        userId: s.user.id,
        workspaceId: s.workspaceId,
        hostId: anyone?.hostId ?? `urn:uuid:${randomUUID()}`,
        clientId: known?.clientId,
        subject: known?.subject,
        state: random(),
        nonce: random(),
        verifier: random(),
        expires: Date.now() + CHATGPT_MINUTES * 60_000,
      };
      const url = new URL(AUTHORIZE);
      url.search = new URLSearchParams({
        client_id: t.clientId ?? NEW_CLIENT,
        ...(known ? { login_hint: known.email } : { agent_name_hint: "Docket" }),
        ext_agent_host_id: t.hostId,
        response_type: "code",
        redirect_uri: REDIRECT,
        scope: SCOPE,
        resource: RESOURCE,
        state: t.state,
        nonce: t.nonce,
        code_challenge: createHash("sha256").update(t.verifier).digest("base64url"),
        code_challenge_method: "S256",
      }).toString();
      return { url: url.toString(), ticket: secrets.seal(JSON.stringify(t), "assistant-sign-in") };
    },

    /** Finishes connecting, with the address the person ended up at. */
    async finish(s: Session, sealed: string | undefined, pasted: string): Promise<void> {
      let t: Ticket;
      try {
        t = JSON.parse(secrets.open(sealed ?? "", "assistant-sign-in")) as Ticket;
      } catch {
        throw new TeamError("invalid", "That sign-in took too long. Start again.");
      }
      if (t.userId !== s.user.id || t.workspaceId !== s.workspaceId || t.expires < Date.now()) throw new TeamError("invalid", "That sign-in took too long. Start again.");
      const back = URL.parse(pasted.trim())?.searchParams;
      if (!back?.get("state")) throw new TeamError("invalid", "Paste the whole address of the page you ended up at. It starts with http://127.0.0.1:1455.");
      if (!same(back.get("state")!, t.state)) throw new TeamError("invalid", "That address is from a different sign-in. Start again.");
      const code = back.get("code");
      if (back.get("error") || !code) throw new TeamError("invalid", "The account wasn't connected: the sign-in was cancelled or refused.");
      const failed = () => new TeamError("invalid", "OpenAI couldn't complete the sign-in. Start again.");
      const given = back.get("client_id");
      const clientId = t.clientId ?? given;
      if (!clientId || clientId === NEW_CLIENT || (given && given !== clientId)) throw failed();

      const { status, answer } = await ask(TOKEN, { grant_type: "authorization_code", client_id: clientId, code, code_verifier: t.verifier, redirect_uri: REDIRECT, resource: RESOURCE });
      if (status !== 200) throw failed();
      // The ID token came straight from OpenAI over TLS, so its signature adds nothing (OpenID Connect Core, 3.1.3.7).
      let claims: Record<string, unknown> = {};
      try {
        claims = JSON.parse(Buffer.from(String(answer.id_token).split(".")[1] ?? "", "base64url").toString("utf8")) as Record<string, unknown>;
      } catch {
        // No usable claims: refused just below.
      }
      const meant = Array.isArray(claims.aud) ? claims.aud.includes(clientId) : claims.aud === clientId;
      if (claims.iss !== ISSUER || !meant || claims.nonce !== t.nonce || !(Number(claims.exp) * 1000 > Date.now()) || typeof claims.sub !== "string" || !claims.sub) throw failed();
      if (t.subject && t.subject !== claims.sub) throw new TeamError("invalid", "That was a different ChatGPT account. To change accounts, choose “Use a different account”.");
      if (!String(answer.scope ?? "").split(" ").includes(USE_PLAN)) throw new TeamError("invalid", "The account wasn't connected, because using its ChatGPT plan wasn't allowed. Start again, and allow that.");
      const got = tokens(s, answer);
      if (!got) throw failed();
      const set = { clientId, hostId: t.hostId, subject: claims.sub, email: typeof claims.email === "string" ? claims.email : "", secret: got.secret, expiresAt: got.expiresAt };
      await db.insert(accounts).values({ workspaceId: s.workspaceId, userId: s.user.id, ...set }).onConflictDoUpdate({ target: [accounts.workspaceId, accounts.userId], set });
    },

    /** A token that will last for the next request. */
    async token(s: Session): Promise<string> {
      const token = await db.transaction(async (tx) => {
        // Held while renewing: each renewal uses up the token before it.
        const [row] = await tx.select().from(accounts).where(own(s)).for("update");
        if (!row?.secret) throw connectFirst();
        const kept = JSON.parse(secrets.open(row.secret, context(s))) as Kept;
        if (row.expiresAt && row.expiresAt.getTime() > Date.now() + EARLY) return kept.access;
        const { status, answer } = await ask(TOKEN, { grant_type: "refresh_token", client_id: row.clientId, refresh_token: kept.refresh, resource: RESOURCE });
        const code = typeof answer.error === "string" ? answer.error : (answer.error as { code?: unknown } | null | undefined)?.code;
        if (OVER.includes(String(code))) {
          await tx.update(accounts).set({ secret: null, expiresAt: null }).where(own(s));
          return null;
        }
        const got = status === 200 ? tokens(s, answer) : null;
        if (!got) throw new TeamError("invalid", "OpenAI couldn't renew your sign-in. Try again in a few minutes.");
        await tx.update(accounts).set({ secret: got.secret, expiresAt: got.expiresAt }).where(own(s));
        return got.access;
      });
      if (!token) throw new TeamError("invalid", "Your ChatGPT sign-in has ended. Connect it again on the Assistant page.");
      return token;
    },

    /** Forgets the sign-in here, and ends it at OpenAI. False if OpenAI couldn't be told. */
    async disconnect(s: Session): Promise<boolean> {
      const row = await db.transaction(async (tx) => {
        const [was] = await tx.select().from(accounts).where(own(s)).for("update");
        await tx.update(accounts).set({ secret: null, expiresAt: null }).where(own(s));
        return was;
      });
      if (!row?.secret) return true;
      try {
        const { refresh } = JSON.parse(secrets.open(row.secret, context(s))) as Kept;
        return (await ask(REVOKE, { token: refresh, token_type_hint: "refresh_token", client_id: row.clientId })).status === 200;
      } catch {
        return false;
      }
    },
  };
}
