import type { ModelConfig } from "@platform/llm/model";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { tables } from "../src/server";
import { setup, type Setup } from "./helpers";

/** Stands in for OpenAI's sign-in. */
let asked: { url: string; fields: Record<string, string> }[] = [];
let answers: { status: number; body: object }[] = [];
const openai = (async (url, init) => {
  asked.push({ url: String(url), fields: Object.fromEntries(init!.body as URLSearchParams) });
  const { status, body } = answers.shift()!;
  return Response.json(body, { status });
}) as typeof fetch;
let made: ModelConfig[] = [];
const h = (await setup(undefined, undefined, undefined, undefined, (c) => (made.push(c), { next: async () => ({ text: "Done.", calls: [], end: "done", raw: [] }) }), undefined, openai)) as Setup;

describe.skipIf(!h)("people's own ChatGPT plans", () => {
  afterAll(() => h?.drop());
  const { team, db, maria, james } = h ?? ({} as Setup);
  const settings = { enabled: true, provider: null, baseUrl: "", model: "", people: ["chatgpt" as const], excludeMail: true, excludePrivate: true, excludeResponses: true };
  const PLAN = "openid email offline_access chatgpt.tokens.use.direct";
  beforeEach(async () => {
    asked = [];
    answers = [];
    made = [];
    await db.delete(tables.assistantAccounts);
    await team.assistant.save(maria, settings);
    for (const s of [maria, james]) await team.assistant.saveOwn(s, { provider: "chatgpt", model: "gpt" });
  });

  const token = (p: URLSearchParams, over: object = {}, claims: object = {}, n = 1) => {
    const id = { iss: "https://auth.openai.com", aud: "oaiapp_1", nonce: p.get("nonce"), sub: "sub1", email: "maria@chat.test", exp: Date.now() / 1000 + 600, ...claims };
    return { status: 200, body: { access_token: `access${n}`, refresh_token: `refresh${n}`, expires_in: 3600, scope: PLAN, id_token: `x.${Buffer.from(JSON.stringify(id)).toString("base64url")}.x`, ...over } };
  };
  async function connect(s = maria, { over = {}, claims = {}, back = {}, another = false }: { over?: object; claims?: object; back?: Record<string, string>; another?: boolean } = {}) {
    const { url, ticket } = await team.assistant.startConnect(s, another);
    const p = new URL(url).searchParams;
    answers = [token(p, over, claims)];
    await team.assistant.finishConnect(s, ticket, `http://127.0.0.1:1455/auth/callback?${new URLSearchParams({ code: "c", state: p.get("state")!, client_id: "oaiapp_1", ...back })}`);
    return p;
  }
  async function ask(s = maria) {
    const id = await team.assistant.ask(s, "Hello");
    await team.assistant.answer(s, id);
    return team.assistant.run(s, id);
  }
  const expire = () => db.update(tables.assistantAccounts).set({ expiresAt: new Date(0) }).where(eq(tables.assistantAccounts.userId, maria.user.id));

  it("answers each person with their own plan, and nobody with another's", async () => {
    await expect(team.assistant.ask(maria, "Hello")).rejects.toThrow("Connect your ChatGPT account");
    const p = await connect();
    expect(p.get("client_id")).toBe("dynamic_agent_client");
    expect(asked[0]!.fields).toMatchObject({ grant_type: "authorization_code", client_id: "oaiapp_1", redirect_uri: p.get("redirect_uri") });
    expect(await ask()).toMatchObject({ status: "done", sentTo: "gpt, from OpenAI, using your own ChatGPT plan" });
    expect(made[0]).toMatchObject({ provider: "chatgpt", apiKey: "access1" });
    expect(await team.assistant.status(maria)).toMatchObject({ perPerson: true, connect: false, account: { email: "maria@chat.test", connected: true } });
    expect(await team.assistant.status(james)).toMatchObject({ perPerson: true, connect: true, account: null });
    await expect(team.assistant.ask(james, "Hello")).rejects.toThrow("Connect your ChatGPT account");
    expect(JSON.stringify(await db.select().from(tables.assistantAccounts))).not.toMatch(/access1|refresh1/);
  });

  it("refuses sign-ins that aren't what was asked for", async () => {
    await expect(connect(maria, { back: { state: "other" } })).rejects.toThrow("different sign-in");
    await expect(connect(maria, { claims: { nonce: "other" } })).rejects.toThrow("couldn't complete");
    await expect(connect(maria, { claims: { aud: "someone" } })).rejects.toThrow("couldn't complete");
    await expect(connect(maria, { claims: { exp: 1 } })).rejects.toThrow("couldn't complete");
    await expect(connect(maria, { over: { scope: "openid email" } })).rejects.toThrow("wasn't allowed");
    const { url, ticket } = await team.assistant.startConnect(maria);
    const address = `http://127.0.0.1:1455/auth/callback?code=c&client_id=oaiapp_1&state=${new URL(url).searchParams.get("state")}`;
    await expect(team.assistant.finishConnect(james, ticket, address)).rejects.toThrow("Start again");
    await expect(team.assistant.finishConnect(maria, ticket, "nonsense")).rejects.toThrow("whole address");
    expect((await team.assistant.status(maria)).account).toBeNull();
  });

  it("renews once for questions at the same time, and notices when the sign-in is over", async () => {
    await connect();
    await expire();
    answers = [token(new URLSearchParams(), {}, {}, 2)];
    asked = [];
    await ask();
    await ask();
    expect(asked).toHaveLength(1);
    expect(asked[0]!.fields).toMatchObject({ grant_type: "refresh_token", refresh_token: "refresh1", client_id: "oaiapp_1" });
    expect(made.map((m) => m.apiKey)).toEqual(["access2", "access2"]);
    // A passing problem doesn't sign anyone out.
    await expire();
    answers = [{ status: 503, body: {} }, { status: 400, body: { error: "invalid_grant" } }];
    expect((await ask()).problem).toMatch(/couldn't renew/);
    expect((await team.assistant.status(maria)).account?.connected).toBe(true);
    expect((await ask()).problem).toMatch(/has ended/);
    expect((await team.assistant.status(maria)).account?.connected).toBe(false);
  });

  it("disconnects, and uses the same registration to come back unless it's another account", async () => {
    const first = await connect();
    answers = [{ status: 200, body: {} }];
    expect(await team.assistant.disconnect(maria)).toBe(true);
    expect(asked.at(-1)!.fields).toMatchObject({ token: "refresh1", token_type_hint: "refresh_token" });
    await expect(connect(maria, { claims: { sub: "sub2" } })).rejects.toThrow("different ChatGPT account");
    const again = await connect();
    expect([again.get("client_id"), again.get("ext_agent_host_id")]).toEqual(["oaiapp_1", first.get("ext_agent_host_id")]);
    expect((await connect(maria, { claims: { sub: "sub2" }, another: true })).get("client_id")).toBe("dynamic_agent_client");
    answers = [{ status: 500, body: {} }];
    expect(await team.assistant.disconnect(maria)).toBe(false);
    expect((await team.assistant.status(maria)).account?.connected).toBe(false);
  });
});
