import { createServer, type Server, type Socket } from "node:net";
import { afterAll, describe, expect, it, vi } from "vitest";
import { SMTPServer } from "smtp-server";
import { createMailTransport, MailProblem, oauthFromEnv, type MailTransport } from "../src/server";
import { setup, type Setup } from "./helpers";

/** Stands in for a provider's token endpoint. */
const site = { address: "ada@gmail.test", refresh: "refresh-1", access: "access-1", withdrawn: false, calls: [] as { url: string; body: URLSearchParams }[], n: 1 };
const jwt = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.x`;
const provider: typeof fetch = async (url, init) => {
  const body = init!.body as URLSearchParams;
  site.calls.push({ url: String(url), body });
  if (site.withdrawn || (body.get("grant_type") === "refresh_token" && body.get("refresh_token") !== site.refresh)) return Response.json({ error: "invalid_grant", error_description: `bad ${site.refresh}` }, { status: 400 });
  site.n++;
  site.refresh = `refresh-${site.n}`;
  site.access = `access-${site.n}`;
  const claims = { aud: body.get("client_id"), email: site.address, preferred_username: site.address };
  return Response.json({ access_token: site.access, refresh_token: site.refresh, expires_in: 3600, id_token: jwt(claims) });
};

const account = { inbox: [] as string[], sent: 0, refuse: false };
const check = (auth: object) => {
  if (account.refuse || !("accessToken" in auth) || auth.accessToken !== site.access) throw new MailProblem("Refused.", true, true);
};
const transport: MailTransport = {
  look: async () => {},
  change: async (_c, _a, changes) => changes.map(() => null),
  verify: async (_c, auth) => check(auth),
  async receive(_c, auth, cursor, each) {
    check(auth);
    for (const [i, raw] of account.inbox.entries()) if (i + 1 > cursor.lastUid) await each({ uid: i + 1, source: Buffer.from(raw), envelope: { from: "", subject: "", messageId: "", date: new Date() } }, "1");
  },
  async send(_c, auth) {
    check(auth);
    account.sent++;
  },
};

const h = (await setup(transport, { redirectUri: "https://team.test/api/mail/oauth/callback", clients: { google: { clientId: "g-id", clientSecret: "g-secret" }, microsoft: { clientId: "m-id" } }, fetch: provider })) as Setup;

it("offers only providers that are set up", () => {
  expect(oauthFromEnv({})).toBeUndefined();
  expect(() => oauthFromEnv({ MAIL_GOOGLE_CLIENT_ID: "x" })).toThrow("APP_URL");
  expect(oauthFromEnv({ MAIL_GOOGLE_CLIENT_ID: "x", APP_URL: "https://team.test" })).toEqual({ redirectUri: "https://team.test/api/mail/oauth/callback", clients: { google: { clientId: "x", clientSecret: undefined } } });
});

describe.skipIf(!h)("signing in to a mail account at its provider", () => {
  afterAll(() => h?.drop());
  const { team, maria, james } = h ?? ({} as Setup);
  const connect = async (s: typeof maria, input: Parameters<typeof team.mail.startSignIn>[1]) => {
    const { url, ticket } = await team.mail.startSignIn(s, input);
    return team.mail.finishSignIn(s, ticket, { state: new URL(url).searchParams.get("state"), code: "the-code" });
  };
  const box = async (id: string) => (await team.mail.mailboxes(maria)).find((b) => b.id === id)!;
  const expire = (id: string) => h.pool.query("update team_mailboxes set access_expires_at = now() where id = $1", [id]);
  let google = "";

  it("sends people to the provider with PKCE and state, and connects on return", async () => {
    const { url, ticket } = await team.mail.startSignIn(maria, { provider: "google", name: "Ada", shared: false });
    const q = new URL(url).searchParams;
    expect(new URL(url).origin).toBe("https://accounts.google.com");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("access_type")).toBe("offline");
    google = await team.mail.finishSignIn(maria, ticket, { state: q.get("state"), code: "the-code" });
    const sent = site.calls.at(-1)!.body;
    const { createHash } = await import("node:crypto");
    expect(createHash("sha256").update(sent.get("code_verifier")!).digest("base64url")).toBe(q.get("code_challenge"));
    expect(await box(google)).toMatchObject({ address: "ada@gmail.test", provider: "google", signedOut: false });
  });

  it("refuses a sign-in started elsewhere, by someone else, or cancelled", async () => {
    const { url, ticket } = await team.mail.startSignIn(maria, { provider: "google", name: "X", shared: false });
    const state = new URL(url).searchParams.get("state");
    const calls = site.calls.length;
    await expect(team.mail.finishSignIn(maria, ticket, { state: "other", code: "c" })).rejects.toThrow("Start again");
    await expect(team.mail.finishSignIn(maria, undefined, { state, code: "c" })).rejects.toThrow("Start again");
    await expect(team.mail.finishSignIn(james, ticket, { state, code: "c" })).rejects.toThrow("Start again");
    await expect(team.mail.finishSignIn(maria, ticket, { state, error: "access_denied" })).rejects.toThrow("cancelled");
    await expect(team.mail.startSignIn(james, { provider: "google", name: "X", shared: true })).rejects.toThrow("access");
    await expect(team.mail.startSignIn(maria, { provider: "nope", name: "X", shared: false })).rejects.toThrow("isn't set up");
    expect(site.calls.length).toBe(calls);
  });

  it("connects Microsoft, and syncs and sends with either", async () => {
    site.address = "bo@outlook.test";
    const ms = await connect(maria, { provider: "microsoft", name: "Bo", shared: true });
    expect(site.calls.at(-1)!.url).toBe("https://login.microsoftonline.com/common/oauth2/v2.0/token");
    expect(await box(ms)).toMatchObject({ provider: "microsoft", address: "bo@outlook.test" });
    account.inbox.push("From: Cy <cy@x.org>\r\nMessage-ID: <1@x.org>\r\nSubject: Hello\r\n\r\nHi");
    await team.mail.check(maria);
    expect((await box(ms)).lastError).toBeNull();
    expect((await team.mail.threads(maria, { mailboxId: ms })).map((t) => t.subject)).toEqual(["Hello"]);
    await team.mail.compose(maria, { mailboxId: ms, to: "cy@x.org", subject: "Re", text: "Hi" });
    await team.mail.deliver();
    expect(account.sent).toBe(1);
    await team.mail.removeMailbox(maria, ms);
  });

  it("renews an access token once, however many ask, and keeps the newest refresh token", async () => {
    // The stand-in has moved on since: line it up with what's stored for Google.
    site.address = "ada@gmail.test";
    await connect(maria, { mailboxId: google });
    const calls = site.calls.length;
    await expire(google);
    for (let i = 0; i < 2; i++) await team.mail.compose(maria, { mailboxId: google, to: "a@b.co", subject: "S", text: "T" });
    await Promise.all([team.mail.deliver(), team.mail.deliver()]);
    expect(site.calls.length).toBe(calls + 1);
    await expire(google);
    await team.mail.check(maria);
    expect(await box(google)).toMatchObject({ lastError: null, signedOut: false });
  });

  it("says when access is withdrawn, stops asking, and reconnects with the mail intact", async () => {
    const before = (await team.mail.threads(maria, { mailboxId: google })).length;
    expect(before).toBeGreaterThan(0);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // Withdrawn while the access token still looked good.
    site.withdrawn = true;
    site.access = "gone";
    await team.mail.check(maria);
    expect(await box(google)).toMatchObject({ signedOut: true, lastError: expect.stringContaining("Google no longer allows access") });
    const calls = site.calls.length;
    await team.mail.check(maria);
    const m = await team.mail.compose(maria, { mailboxId: google, to: "a@b.co", subject: "S", text: "T" });
    await team.mail.deliver();
    expect((await team.mail.thread(maria, m.threadId)).messages[0]).toMatchObject({ state: "failed", error: expect.stringContaining("Connect it again") });
    expect(site.calls.length).toBe(calls);
    expect(log).not.toHaveBeenCalled();
    log.mockRestore();

    site.withdrawn = false;
    site.address = "someone-else@gmail.test";
    await expect(connect(maria, { mailboxId: google })).rejects.toThrow("Sign in as ada@gmail.test");
    site.address = "ada@gmail.test";
    expect(await connect(maria, { mailboxId: google })).toBe(google);
    expect(await box(google)).toMatchObject({ signedOut: false, lastError: null });
    expect((await team.mail.threads(maria, { mailboxId: google })).length).toBe(before);
    await team.mail.retry(maria, m.id);
    expect(await team.mail.deliver()).toBe(1);
  });

  it("explains a mail server that refuses a good sign-in", async () => {
    account.refuse = true;
    await team.mail.check(maria);
    account.refuse = false;
    expect(await box(google)).toMatchObject({ signedOut: false, lastError: expect.stringContaining("IMAP or SMTP may be turned off") });
  });

  it("stores tokens only sealed, and never shows them", async () => {
    const { rows } = await h.pool.query("select row_to_json(m)::text j from team_mailboxes m");
    const all = rows.map((r: { j: string }) => r.j).join() + JSON.stringify(await team.mail.mailboxes(maria));
    expect(all).not.toMatch(/refresh-\d|access-\d|g-secret/);
  });
});

describe("XOAUTH2 on the wire", () => {
  const good = Buffer.from("user=ada@x.org\x01auth=Bearer good\x01\x01").toString("base64");
  /** Just enough IMAP to sign in. */
  function imapServer(): Promise<Server> {
    const server = createServer((c: Socket) => {
      let waiting = "";
      c.on("error", () => {});
      c.write("* OK ready\r\n");
      c.on("data", (d) => {
        for (const line of d.toString().split("\r\n").slice(0, -1)) {
          if (waiting) {
            c.write(`${waiting} NO refused\r\n`);
            waiting = "";
            continue;
          }
          const [tag, cmd, ...rest] = line.split(" ");
          if (cmd === "CAPABILITY") c.write(`* CAPABILITY IMAP4rev1 AUTH=XOAUTH2 SASL-IR\r\n${tag} OK\r\n`);
          else if (cmd === "AUTHENTICATE" && rest[1] === good) c.write(`${tag} OK signed in\r\n`);
          else if (cmd === "AUTHENTICATE") {
            waiting = tag!;
            c.write(`+ ${Buffer.from('{"status":"400"}').toString("base64")}\r\n`);
          } else c.write(`${tag} OK\r\n`);
        }
      });
    });
    return new Promise((r) => server.listen(0, "127.0.0.1", () => r(server)));
  }

  it("signs in to IMAP and SMTP with an access token", async () => {
    const smtp = new SMTPServer({ authMethods: ["XOAUTH2"], allowInsecureAuth: true, logger: false, onAuth: (a, _s, cb) => (a.accessToken === "good" && a.username === "ada@x.org" ? cb(null, { user: a.username }) : cb(null, { data: { status: "401", schemes: "bearer" } })) });
    smtp.on("error", () => {});
    await new Promise<void>((r) => smtp.listen(0, "127.0.0.1", r));
    const imap = await imapServer();
    const at = (port: number) => ({ host: "127.0.0.1", port, secure: false });
    const config = { user: "ada@x.org", oauth: "google" as const, imap: at((imap.address() as { port: number }).port), smtp: at((smtp.server.address() as { port: number }).port) };
    const t = createMailTransport({ insecure: true });
    await t.verify(config, { accessToken: "good" });
    const refused = { permanent: true, refused: true, message: expect.not.stringContaining("expired-token") };
    await expect(t.verify(config, { accessToken: "expired-token" })).rejects.toMatchObject(refused);
    await expect(t.send(config, { accessToken: "expired-token" }, { from: "ada@x.org", to: ["b@y.org"] }, Buffer.from("x"))).rejects.toMatchObject(refused);
    imap.close();
    await new Promise<void>((r) => smtp.close(() => r()));
  });
});
