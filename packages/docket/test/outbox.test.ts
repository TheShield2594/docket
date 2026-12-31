import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { MailError, type Message } from "@platform/mail";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FormDefinitionInput } from "../src/schema";
import { createFormService, createOutbox, createResponseService, findPublishedForm, tables, type PublishedForm } from "../src/server";
import { validateFormDefinition } from "../src/validate";
import { formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe("the receipt setting", () => {
  it("only takes an email question outside a group", () => {
    const check = (fieldId: string) =>
      validateFormDefinition(
        formInput(
          [
            { id: "mail", type: "email", label: "Email" },
            { id: "name", type: "text", label: "Name" },
            { id: "kids", type: "group", label: "Kids", fields: [{ id: "kid_mail", type: "email", label: "Email" }] },
          ],
          { settings: { receipt: { email: { fieldId } } } },
        ),
      );
    expect(check("mail").ok).toBe(true);
    for (const id of ["name", "kid_mail", "gone"]) expect(check(id)).toMatchObject({ ok: false, errors: [{ code: "unknown_email_field", path: ["settings", "receipt", "email", "fieldId"] }] });
  });
});

describe.skipIf(!h)("outbox", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const editor = auth.sessionFromCookie(auth.signIn("usr_dev_james"))!;
  const admin = auth.sessionFromCookie(auth.signIn("usr_dev_maria"))!;
  const viewer = auth.sessionFromCookie(auth.signIn("usr_dev_lena"))!;
  const formsSvc = createFormService({ db: h.db, auth });
  let clock = new Date();
  let sent: Message[] = [];
  let fail: MailError | null = null;
  const send = vi.fn(async (m: Message) => {
    if (fail) throw fail;
    sent.push(m);
    return { id: m.id ?? "x" };
  });
  const outbox = createOutbox({ db: h.db, auth, mail: { send }, baseUrl: "https://forms.example.org/", secret: "m".repeat(32), now: () => clock });
  const service = (limits?: Record<string, number>, withMail = true) => createResponseService({ db: h.db, billing: createMemoryBilling(limits ? { limits } : {}), ...(withMail ? { outbox } : {}), now: () => clock });
  const today = "2026-12-12";
  const rows = () => h.db.select().from(tables.outbox);
  const later = (minutes: number) => (clock = new Date(clock.getTime() + minutes * 60_000));

  beforeEach(async () => {
    clock = new Date("2026-12-12T10:00:00Z");
    sent = [];
    fail = null;
    send.mockClear();
    await h.db.delete(tables.outbox);
    await h.db.delete(tables.formWatchers);
  });

  let n = 0;
  async function publish(extra: Partial<FormDefinitionInput> = {}): Promise<PublishedForm> {
    const slug = `mail-${++n}`;
    const f = await formsSvc.create(editor, { title: "T", slug });
    const definition = formInput(
      [
        { id: "mail", type: "email", label: "Email" },
        { id: "colour", type: "dropdown", label: "Colour <b>", options: [{ value: "r", label: "Red & round" }] },
        { id: "has_pet", type: "checkbox", label: "Pet?" },
        { id: "pet", type: "text", label: "Pet name", visibleIf: "has_pet == true" },
        { id: "kids", type: "group", label: "Kids", rowLabel: "{{ kid }}", fields: [{ id: "kid", type: "text", label: "Child" }] },
        { id: "web", type: "text", label: "Site" },
      ],
      { settings: { receipt: { email: { fieldId: "mail" } } }, ...extra },
    );
    await formsSvc.saveDraft(editor, f.id, definition, f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, f.id, await formsSvc.previewPublish(editor, f.id));
    return (await findPublishedForm(h.db, slug))!;
  }
  const answers = { mail: "ada@Example.org", colour: "r", has_pet: false, pet: "Rex", kids: [{ _rowId: "row_a", kid: "Bo" }], web: '<img src="https://t.example/p.gif">' };

  it("sends one receipt with the answers, leaving out hidden ones and loading nothing", async () => {
    const out = await service().submit(await publish(), { answers, today });
    if (!out.ok) throw new Error("not saved");
    expect(out.emailed).toBe(true);
    expect(sent).toEqual([]);
    // Neither the address nor an answer is copied to the outbox.
    expect(JSON.stringify(await rows()).replace(/_[0-9A-Z]{20,}/g, "")).not.toMatch(/ada@|Rex|Red/i);
    expect(await outbox.deliver()).toBe(1);
    expect(await outbox.deliver()).toBe(0);
    expect(sent).toHaveLength(1);
    const [m] = sent as [Message];
    expect(m).toMatchObject({ to: "ada@example.org", subject: "Your answers: Test form" });
    for (const part of [m.text, m.html!]) {
      expect(part).toContain(out.reference);
      expect(part).toContain("Bo");
      expect(part).not.toContain("Rex");
      expect(part).not.toContain("Pet name");
    }
    expect(m.text).toContain("Colour <b>: Red & round");
    expect(m.html).not.toContain("Colour <b>");
    expect(m.html).not.toMatch(/<img|(?:src|background)\s*=\s*["']?https?:/i);
  });

  it("keeps the response when the mail server fails, and tries again", async () => {
    fail = new MailError("unavailable", "Couldn't reach the mail server.");
    const out = await service().submit(await publish(), { answers, today });
    expect(out.ok).toBe(true);
    expect(await outbox.deliver()).toBe(0);
    expect(await rows()).toMatchObject([{ state: "queued", attempts: 1, error: "Couldn't reach the mail server." }]);
    // Not before its time.
    await outbox.deliver();
    expect(send).toHaveBeenCalledTimes(1);
    fail = null;
    later(1);
    expect(await outbox.deliver()).toBe(1);
    expect(send.mock.calls[0]![0].id).toBe(send.mock.calls[1]![0].id);
    expect(await rows()).toMatchObject([{ state: "sent", attempts: 2, error: null }]);
  });

  it("gives up after a day of trying, or at once when refused", async () => {
    const form = await publish();
    fail = new MailError("unavailable", "No.");
    await service().submit(form, { answers, today });
    for (let i = 0; i < 12; i++) {
      await outbox.deliver();
      later(721);
    }
    expect(await rows()).toMatchObject([{ state: "failed", attempts: 8 }]);
    await h.db.delete(tables.outbox);
    fail = new MailError("refused", "No.");
    await service().submit(form, { answers, today });
    await outbox.deliver();
    expect(await rows()).toMatchObject([{ state: "failed", attempts: 1 }]);
  });

  it("sends once with two workers, and picks up after one that stopped", async () => {
    await service().submit(await publish(), { answers, today });
    await Promise.all([outbox.deliver(), outbox.deliver(), outbox.deliver()]);
    expect(sent).toHaveLength(1);
    await h.db.update(tables.outbox).set({ state: "sending" });
    later(4);
    expect(await outbox.deliver()).toBe(0);
    later(2);
    expect(await outbox.deliver()).toBe(1);
  });

  it("sends no receipt without an address, with it off, or when the response is gone", async () => {
    const form = await publish();
    expect(await service().submit(form, { answers: { ...answers, mail: undefined }, today })).toMatchObject({ emailed: false });
    expect(await service().submit(await publish({ settings: {} }), { answers, today })).toMatchObject({ emailed: false });
    expect(await service(undefined, false).submit(form, { answers, today })).toMatchObject({ ok: true, emailed: false });
    expect(await rows()).toEqual([]);
    const out = await service().submit(form, { answers, today });
    await h.db.delete(tables.responses).where(eq(tables.responses.id, (out as { id: string }).id));
    expect(await rows()).toEqual([]);
    expect(send).not.toHaveBeenCalled();
  });

  it("leaves the answers out if the form says so, and uses its own words", async () => {
    const form = await publish({ settings: { receipt: { includeAnswers: false, email: { fieldId: "mail", subject: "Got it", intro: "Hello.\n\nWe'll write." } } } });
    await service().submit(form, { answers, today });
    await outbox.deliver();
    expect(sent[0]!.subject).toBe("Got it");
    expect(sent[0]!.text).toContain("We'll write.");
    expect(sent[0]!.text).not.toContain("Red");
  });

  it("drops a receipt still waiting when some of the answers have been redacted", async () => {
    const form = await publish();
    const out = await service().submit(form, { answers, today });
    await h.db.update(tables.responses).set({ redactedFields: ["name"] }).where(eq(tables.responses.id, (out as { id: string }).id));
    await outbox.deliver();
    expect(sent).toHaveLength(0);
    expect((await rows()).map((r) => r.state)).toEqual(["dropped"]);
  });

  it("puts answers in the receipt's own words, as people read them", async () => {
    const intro = "You chose {{ colour }}, from {{ web }}.";
    const form = await publish({ settings: { receipt: { includeAnswers: false, email: { fieldId: "mail", intro } } } });
    await service().submit(form, { answers, today });
    await outbox.deliver();
    expect(sent[0]!.text).toContain(`You chose Red & round, from ${answers.web}.`);
    expect(sent[0]!.html).toContain("You chose Red &#38; round");
    expect(sent[0]!.html).not.toMatch(/<img/i);
  });

  it("only warns about words in the receipt that can't be filled in", () => {
    for (const intro of ["Hello {{ nobody }}", "Hello {{ mail"]) {
      const out = validateFormDefinition(formInput([{ id: "mail", type: "email", label: "Email" }], { settings: { receipt: { email: { fieldId: "mail", intro } } } }));
      expect(out.ok).toBe(true);
      expect(out.warnings.some((w) => w.path.includes("intro"))).toBe(true);
    }
  });

  it("emails a resume link without keeping the address or the link", async () => {
    const form = await publish();
    const saved = await service().saveProgress(form, { answers: { colour: "r" }, today });
    if (!saved.ok) throw new Error();
    expect(await outbox.sendResumeLink(form, "x", { ...saved, to: "secret-ada@example.org" })).toBe(true);
    expect(sent[0]!.text).toContain(`https://forms.example.org/f/x/resume/${saved.token}`);
    const { rows: found } = await h.pool.query("select table_name as t from information_schema.tables where table_schema = 'public' and table_name like 'docket\\_%'");
    for (const { t } of found as { t: string }[]) {
      const { rows: all } = await h.pool.query(`select x::text as x from "${t}" x`);
      expect(JSON.stringify(all), t).not.toMatch(new RegExp(`secret-ada|${saved.token}`));
    }
    fail = new MailError("unavailable", "No.");
    expect(await outbox.sendResumeLink(form, "x", { ...saved, to: "ada@example.org" })).toBe(false);
  });

  it("emails the next person their link, and says when it couldn't", async () => {
    const form = await publish();
    const link = { token: "tok_1", expiresAt: new Date("2027-01-11T12:00:00Z"), label: "Employer <b>", to: "boss@example.org" };
    expect(await outbox.sendPartLink(form, "x", link)).toBe(true);
    expect(sent[0]).toMatchObject({ to: "boss@example.org", text: expect.stringMatching(/Employer <b>\. The link works until January 11, 2027[^]*https:\/\/forms\.example\.org\/f\/x\/part\/tok_1/) });
    expect(sent[0]!.html).not.toContain("<b>");
    fail = new MailError("unavailable", "No.");
    expect(await outbox.sendPartLink(form, "x", link)).toBe(false);
    fail = new Error("A fault of ours.") as MailError;
    await expect(outbox.sendPartLink(form, "x", link)).rejects.toThrow("A fault of ours.");
  });

  it("tells whoever was chosen about new responses, without the answers, until they turn it off", async () => {
    const form = await publish({ settings: {} });
    await expect(outbox.watch(viewer, form.id, "usr_dev_lena", "each")).rejects.toThrow();
    await expect(outbox.watch(editor, form.id, "usr_nobody", "each")).rejects.toThrow("isn't in this workspace");
    await outbox.watch(editor, form.id, "usr_dev_maria", "each");
    expect(await outbox.watchers(editor, form.id)).toMatchObject([{ mode: "each" }, { mode: null }, { mode: null }]);
    const out = await service().submit(form, { answers, today });
    await outbox.deliver();
    expect(sent).toMatchObject([{ to: "maria@example.test", subject: "New response: Test form" }]);
    expect(sent[0]!.text).toContain(`https://forms.example.org/docket/responses/${(out as { id: string }).id}`);
    // Without the links, whose random letters can spell anything.
    expect(sent[0]!.text.replace(/https?:\S+/g, "")).not.toMatch(/ada|Red/i);

    await service().submit(form, { answers, today });
    const token = new URL(sent[0]!.unsubscribeUrl!).searchParams.get("t")!;
    expect(await outbox.describeOff(token)).toContain("Test form");
    expect(await outbox.turnOff(`${token}x`)).toBe(false);
    expect(await outbox.turnOff(token)).toBe(true);
    // The one already waiting isn't sent either.
    await outbox.deliver();
    expect(sent).toHaveLength(1);
    expect((await rows()).map((r) => r.state).sort()).toEqual(["dropped", "sent"]);
  });

  it("sums up a day in the morning, and says nothing about a quiet one", async () => {
    const form = await publish({ settings: { timezone: "America/New_York" } });
    await outbox.watch(editor, form.id, "usr_dev_james", "daily");
    later(1);
    await service().submit(form, { answers, today });
    await service().submit(form, { answers, today });
    await outbox.summarise();
    clock = new Date("2026-12-13T11:30:00Z"); // 06:30 there
    await outbox.summarise();
    expect(await rows()).toEqual([]);
    clock = new Date("2026-12-13T12:05:00Z");
    await Promise.all([outbox.summarise(), outbox.summarise()]);
    await outbox.deliver();
    expect(sent.map((m) => m.subject)).toEqual(["2 new responses: Test form"]);
    clock = new Date("2026-12-14T12:05:00Z");
    await outbox.summarise();
    await outbox.deliver();
    expect(sent).toHaveLength(1);
  });

  it("tells admins about the plan's limit once a day, unless they'd rather not", async () => {
    const svc = service({ "docket.responses": 0 });
    const form = await publish({ settings: {} });
    for (let i = 0; i < 3; i++) expect(await svc.submit(form, { answers, today })).toMatchObject({ ok: true, overLimit: true });
    await outbox.deliver();
    expect(sent.map((m) => m.to)).toEqual(["maria@example.test"]);
    // Space is its own limit, with its own email.
    for (let i = 0; i < 2; i++) await outbox.overLimit("wsp_dev", "storage");
    await outbox.deliver();
    expect(sent.map((m) => m.subject)).toEqual([expect.stringMatching(/limit for responses/), expect.stringMatching(/limit for form uploads/)]);
    later(24 * 60);
    await outbox.turnOff(new URL(sent[0]!.unsubscribeUrl!).searchParams.get("t")!);
    await svc.submit(form, { answers, today });
    await outbox.deliver();
    expect(sent).toHaveLength(2);
    expect(await outbox.limitMail(admin)).toBe(false);
    await outbox.setLimitMail(admin, true);
    expect(await outbox.limitMail(admin)).toBe(true);
    await expect(outbox.setLimitMail(editor, false)).rejects.toThrow();
  });

  it("forgets what's finished after a month", async () => {
    await service().submit(await publish(), { answers, today });
    await outbox.deliver();
    await outbox.tidy();
    expect(await rows()).toHaveLength(1);
    later(31 * 24 * 60);
    await outbox.tidy();
    expect(await rows()).toEqual([]);
  });
});
