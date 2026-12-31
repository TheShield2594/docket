import { AccessDenied, createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import type { Message } from "@platform/mail";
import { createHmac } from "node:crypto";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { asc, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { applyRetention, createFormService, createInboxService, createOutbox, createResponseService, createWebhooks, findPublishedForm, MAX_WEBHOOKS, tables, targetRulesFromEnv, WEBHOOK_EVENTS, type WebhookPayload } from "../src/server";
import { checkTarget, isPublicAddress, post, type Resolve } from "../src/server/webhook-target";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

describe("where webhooks may go", () => {
  it("tells public addresses from the rest", () => {
    for (const a of ["8.8.8.8", "1.1.1.1", "2606:4700::1111"]) expect(isPublicAddress(a), a).toBe(true);
    for (const a of ["127.0.0.1", "10.0.0.1", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "fd00:ec2::254", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "nonsense"]) expect(isPublicAddress(a), a).toBe(false);
  });

  it("refuses addresses it can tell are wrong, however they're written", () => {
    const refused = (url: string, rules = {}) => {
      expect(() => checkTarget(url, rules), url).toThrow();
    };
    for (const url of ["nonsense", "http://example.com/", "ftp://example.com/", "https://me:pw@example.com/", "https://localhost/", "https://x.localhost./", "https://127.0.0.1/", "https://2130706433/", "https://0x7f.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/", "https://169.254.169.254/latest", `https://example.com/${"x".repeat(2000)}`]) refused(url);
    expect(checkTarget(" https://example.com/a?b=1#c ", {}).href).toBe("https://example.com/a?b=1");
    const rules = targetRulesFromEnv({ ALLOW_HTTP_WEBHOOKS: "true", WEBHOOK_ALLOWED_HOSTS: "Localhost, 10.1.0.0/16,::1" });
    for (const url of ["http://localhost:9/", "http://10.1.2.3/", "https://[::1]/"]) expect(checkTarget(url, rules).href).toBe(url);
    refused("https://10.2.0.1/", rules);
    expect(targetRulesFromEnv({})).toEqual({ allowHttp: false, allowed: [] });
  });

  it("checks where a name leads each time, and connects nowhere if any of it is private", async () => {
    const to = (...addresses: string[]): Resolve => (_h, _o, done) => done(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
    for (const addresses of [["127.0.0.1"], ["8.8.8.8", "10.0.0.1"], ["::1"], []]) expect(await post("https://hooks.example.com/", {}, "{}", {}, { resolve: to(...addresses) })).toMatchObject({ status: null, error: expect.stringContaining("private network") });
    const gone: Resolve = (_h, _o, done) => done(Object.assign(new Error("no"), { code: "ENOTFOUND" }), []);
    expect((await post("https://hooks.example.com/", {}, "{}", {}, { resolve: gone })).error).toBe("There's no such server.");
    expect((await post("http://hooks.example.com/", {}, "{}", {})).error).toContain("https://");
  });
});

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("webhooks", () => {
  type Got = { path: string; headers: IncomingHttpHeaders; body: string };
  let got: Got[] = [];
  let answer: number | "silence" = 204;
  let server: Server;
  let base = "";
  beforeAll(async () => {
    server = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      got.push({ path: req.url!, headers: req.headers, body: Buffer.concat(chunks).toString() });
      if (answer !== "silence") res.writeHead(answer, { location: "/elsewhere" }).end("ok");
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await h.drop();
  });

  let clock = new Date();
  const now = () => clock;
  const later = (minutes: number) => void (clock = new Date(clock.getTime() + minutes * 60_000));
  beforeEach(async () => {
    [got, answer, clock] = [[], 204, new Date()];
    await h.db.delete(tables.webhooks);
    await h.db.delete(tables.outbox);
  });

  const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, { user: { id: "usr_other", name: "O", email: "o@x.org" }, workspaceId: "ws_other", role: "admin" as const }], env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const [editor, admin, viewer, other] = [as("usr_dev_james"), as("usr_dev_maria"), as("usr_dev_lena"), as("usr_other")];
  const formsSvc = createFormService({ db: h.db, auth });
  const inbox = createInboxService({ db: h.db, auth });
  const responses = createResponseService({ db: h.db, billing: createMemoryBilling(), now });
  // Reversible, and tied to its context, as the real one is.
  const secrets = {
    seal: (plain: string, context: string) => Buffer.from(JSON.stringify([context, plain])).toString("base64"),
    open: (sealed: string, context: string) => {
      const [was, plain] = JSON.parse(Buffer.from(sealed, "base64").toString()) as [string, string];
      if (was !== context) throw new Error("Moved.");
      return plain;
    },
  };
  const hooks = createWebhooks({ db: h.db, auth, secrets, now, rules: { allowHttp: true, allowed: ["127.0.0.0/8"] }, timeoutMs: 300 });
  const all = [...WEBHOOK_EVENTS];

  let n = 0;
  async function publish(settings: object = {}) {
    const { id } = await formsSvc.create(editor, { title: "Grants", slug: `hooks-${++n}` });
    await formsSvc.saveDraft(editor, id, formInput([{ id: "name", type: "text", label: "Name" }, { id: "plan", type: "text", label: "Plan" }], { settings: { docket: { statuses: ["new", "review"], outcomes: ["yes"], reasonRequiredFor: [] }, ...settings } }), (await formsSvc.get(editor, id)).draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, id, await formsSvc.previewPublish(editor, id));
    return (await findPublishedForm(h.db, `hooks-${n}`))!;
  }
  type Form = Awaited<ReturnType<typeof publish>>;
  async function submit(form: Form, answers: object = { name: "Ada", plan: "secret plan" }) {
    const out = await responses.submit(form, { answers, today: "2026-01-01" });
    if (!out.ok) throw new Error(out.reason);
    return out;
  }
  const add = (form: Form, events: string[] = all, path = "/in") => hooks.create(editor, form.id, { url: base + path, events });
  const payloads = () => got.map((g) => JSON.parse(g.body) as WebhookPayload);
  const log = (form: Form) => hooks.deliveries(editor, form.id);
  const stored = () => h.db.select().from(tables.webhookDeliveries).orderBy(asc(tables.webhookDeliveries.createdAt));

  it("sends one signed message for a response, which the shown secret verifies", async () => {
    const form = await publish();
    const { id: hook, secret } = await add(form, ["response.submitted"]);
    const { id } = await submit(form);
    expect(got).toEqual([]);
    expect(await hooks.deliver()).toBe(1);
    expect(await hooks.deliver()).toBe(0);
    expect(got).toHaveLength(1);
    const { headers, body, path } = got[0]!;
    const [, t, v1] = /^t=(\d+),v1=([0-9a-f]{64})$/.exec(headers["docket-signature"] as string)!;
    expect(createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")).toBe(v1);
    expect(path).toBe("/in");
    expect(headers).toMatchObject({ "docket-event": "response.submitted", "content-type": "application/json; charset=utf-8" });
    expect(JSON.parse(body)).toMatchObject({ type: "response.submitted", actor: "respondent", response: { id, formVersion: 1, status: "new", data: { name: "Ada" } } });
    const [entry] = await log(form);
    expect(entry).toMatchObject({ id: headers["docket-delivery"], webhookId: hook, state: "sent", attempts: [{ status: 204, error: null }] });
    // The secret isn't readable, nor given out again.
    expect(JSON.stringify(await h.db.select().from(tables.webhooks))).not.toContain(secret);
    expect(JSON.stringify(await hooks.list(editor, form.id))).not.toContain("secret");
  });

  it("tells of everything that happens to a response, and only what was asked for", async () => {
    const form = await publish({ respondentEdit: { enabled: true } });
    await add(form);
    await add(form, ["response.closed"], "/closed");
    const { id, edit } = await submit(form);
    await responses.saveEdit(form, edit!.token, { answers: { name: "Bo", plan: "p" }, revision: 1, today: "2026-01-01" });
    await inbox.setStatus(editor, id, "review");
    await inbox.decide(editor, id, "yes", null);
    await inbox.undoDecision(editor, id);
    await inbox.assignMany(editor, [id], "usr_dev_lena");
    await inbox.addNote(editor, id, "Not for others");
    await inbox.closeMany(editor, [id]);
    await inbox.reopen(editor, id);
    later(1);
    while (await hooks.deliver());
    const main = payloads().filter((_, i) => got[i]!.path === "/in");
    expect(main.map((p) => p.type).sort()).toEqual(all.filter((e) => e !== "response.part_submitted" && e !== "response.deleted").sort());
    expect(main.find((p) => p.type === "response.assigned")).toMatchObject({ actor: "usr_dev_james", response: { assigneeId: "usr_dev_lena" } });
    expect(got.filter((g) => g.path === "/closed")).toHaveLength(1);
    // One event, whichever webhook it went to.
    expect(new Set(payloads().filter((p) => p.type === "response.closed").map((p) => p.id)).size).toBe(1);
    expect(JSON.stringify(got)).not.toContain("Not for others");
  });

  it("keeps no answers of a response that was deleted, by someone or by age", async () => {
    const form = await publish({ retention: { deleteAfterDays: 1 } });
    await add(form);
    const { id } = await submit(form);
    await inbox.remove(admin, id);
    later(1);
    await hooks.deliver();
    expect(payloads()).toMatchObject([{ type: "response.deleted", actor: "usr_dev_maria", response: { id, formId: form.id, workspaceId: form.workspaceId } }]);
    expect(Object.keys(payloads()[0]!.response!)).toHaveLength(3);
    expect(JSON.stringify(await stored())).not.toContain("secret plan");
    expect((await log(form)).map((d) => d.state).sort()).toEqual(["dropped", "sent"]);
    const old = await submit(form);
    await applyRetention(h.db, new Date(Date.now() + 2 * 86_400_000));
    later(3 * 1440);
    await hooks.deliver();
    expect(payloads().at(-1)).toMatchObject({ type: "response.deleted", actor: "system", response: { id: old.id } });
  });

  it("takes redacted answers out of what waits and what was sent", async () => {
    const form = await publish();
    await add(form, ["response.submitted"]);
    const { id } = await submit(form);
    await inbox.redact(admin, id, { fields: ["plan"], notes: false });
    expect(JSON.stringify(await stored())).not.toContain("secret plan");
    await hooks.deliver();
    expect(payloads()).toMatchObject([{ response: { data: { name: "Ada" }, meta: { redactedFields: ["plan"] } } }]);
  });

  it("loses nothing to a crash, and queues nothing for a change that didn't happen", async () => {
    const form = await publish();
    await add(form);
    const { id } = await submit(form);
    await expect(inbox.setStatus(editor, id, "new")).rejects.toThrow();
    expect(await stored()).toHaveLength(1);
    // A worker took it and died.
    await h.db.update(tables.webhookDeliveries).set({ state: "sending", tries: 1, nextAttemptAt: new Date(clock.getTime() + 120_000) });
    expect(await hooks.deliver()).toBe(0);
    later(3);
    expect((await Promise.all([hooks.deliver(), hooks.deliver()])).sort()).toEqual([0, 1]);
    expect(got).toHaveLength(1);
  });

  it("tries again for a day, then turns it off and says so", async () => {
    const form = await publish();
    const { id: hook } = await add(form);
    answer = 500;
    const { id } = await submit(form);
    const began = clock.getTime();
    for (let i = 0; i < 40 && (await hooks.list(editor, form.id))[0]!.enabled; i++) {
      await hooks.deliver();
      later(45);
    }
    expect(got).toHaveLength(8);
    expect(clock.getTime() - began).toBeGreaterThan(23 * 3_600_000);
    const [entry] = await log(form);
    expect(entry).toMatchObject({ state: "failed" });
    expect(entry!.attempts.map((a) => a.status)).toEqual(Array(8).fill(500));
    expect((await hooks.list(editor, form.id))[0]).toMatchObject({ enabled: false, disabledReason: "It answered with 500." });

    const sent: Message[] = [];
    const outbox = createOutbox({ db: h.db, auth, now, baseUrl: "https://x.test", secret: "m".repeat(32), mail: { send: async (m) => (sent.push(m), { id: "1" }) } });
    await outbox.deliver();
    expect(sent).toMatchObject([{ to: "james@example.test", subject: "A webhook was turned off: Test form" }]);
    expect(sent[0]!.text).toContain(`https://x.test/docket/forms/${form.id}/webhooks`);

    // Nothing is queued while it's off. It can be sent by hand, and turned on.
    await inbox.setStatus(editor, id, "review");
    expect(await stored()).toHaveLength(1);
    answer = 200;
    expect(await hooks.redeliver(editor, entry!.id)).toMatchObject({ status: 200, error: null });
    await hooks.setEnabled(editor, hook, true);
    expect((await hooks.list(editor, form.id))[0]).toMatchObject({ enabled: true, disabledAt: null });
    expect((await log(form))[0]!.attempts).toHaveLength(9);
  });

  it("stays on if other things get through", async () => {
    const form = await publish();
    await add(form);
    await submit(form);
    answer = 500;
    await hooks.deliver();
    later(1);
    answer = 200;
    await submit(form);
    await hooks.deliver();
    await h.db.update(tables.webhookDeliveries).set({ tries: 7, state: "queued", nextAttemptAt: clock });
    answer = 500;
    await hooks.deliver();
    expect((await hooks.list(editor, form.id))[0]!.enabled).toBe(true);
  });

  it("follows no redirects, and gives up on a slow answer", async () => {
    const form = await publish();
    const { id } = await add(form);
    answer = 302;
    expect(await hooks.test(editor, id)).toMatchObject({ status: 302, error: expect.stringContaining("redirect") });
    expect(got.map((g) => g.path)).toEqual(["/in"]);
    answer = "silence";
    expect(await hooks.test(editor, id)).toMatchObject({ status: null, error: "It didn't answer within 0.3 seconds." });
    answer = 200;
    expect(await hooks.test(editor, id)).toMatchObject({ status: 200, error: null });
    expect(payloads().at(-1)).toMatchObject({ type: "ping", response: null });
    expect(await hooks.deliver()).toBe(0);
  });

  it("checks what's asked for, and who asks", async () => {
    const form = await publish();
    const { id, secret } = await add(form);
    await expect(hooks.create(editor, form.id, { url: base, events: ["nope"] })).rejects.toThrow(/at least one/);
    await expect(createWebhooks({ db: h.db, auth, secrets }).create(editor, form.id, { url: "https://10.0.0.1/", events: all })).rejects.toThrow(/private network/);
    for (const run of [() => hooks.list(viewer, form.id), () => hooks.update(viewer, id, { url: base, events: all }), () => hooks.test(viewer, id)]) await expect(run()).rejects.toBeInstanceOf(AccessDenied);
    for (const run of [() => hooks.list(other, form.id), () => hooks.remove(other, id), () => hooks.replaceSecret(other, id), () => hooks.redeliver(editor, "dlv_no"), () => hooks.remove(editor, "whk_no")]) await expect(run()).rejects.toMatchObject({ code: "not_found" });
    await hooks.update(editor, id, { url: `${base}/new`, events: ["response.closed"] });
    const again = await hooks.replaceSecret(editor, id);
    expect(again).not.toBe(secret);
    await hooks.test(editor, id);
    expect(got[0]!.path).toBe("/new");
    const [, t, v1] = /^t=(\d+),v1=(.*)$/.exec(got[0]!.headers["docket-signature"] as string)!;
    expect(createHmac("sha256", again).update(`${t}.${got[0]!.body}`).digest("hex")).toBe(v1);
    // A secret that can't be read is said, not thrown.
    const quiet = vi.spyOn(console, "error").mockImplementation(() => {});
    await h.db.update(tables.webhooks).set({ secret: secrets.seal("x", "elsewhere") });
    expect((await hooks.test(editor, id)).error).toContain("new secret");
    quiet.mockRestore();
    for (let i = 1; i < MAX_WEBHOOKS; i++) await add(form);
    await expect(add(form)).rejects.toThrow(/at most/);
    later(31 * 1440);
    await hooks.tidy();
    expect(await log(form)).toEqual([]);
    await hooks.remove(editor, id);
    expect(await h.db.select().from(tables.webhooks).where(eq(tables.webhooks.id, id))).toEqual([]);
  });
});
