import { afterAll, describe, expect, it } from "vitest";
import type { MailTransport } from "../src/server";
import { mentionToken } from "../src/text";
import { setup, type Setup } from "./helpers";

const inboxes: Record<string, Buffer[]> = {};
const transport: MailTransport = {
  look: async () => {},
  change: async (_c, _a, changes) => changes.map(() => null),
  verify: async () => {},
  async receive(c, _auth, cursor, each) {
    for (const [i, source] of (inboxes[c.user] ?? []).entries()) if (i + 1 > cursor.lastUid) await each({ uid: i + 1, source, envelope: { from: "", subject: "", messageId: "", date: new Date() } }, "1");
  },
  send: async () => {},
};
const h = (await setup(transport)) as Setup;
let n = 0;
const eml = (from: string, to: string, subject: string, body = "Hello.") => Buffer.from(`Message-ID: <${++n}@test>\r\nDate: Mon, 02 Mar 2026 09:00:00 +0000\r\nFrom: ${from}\r\nTo: ${to}\r\nSubject: ${subject}\r\nMIME-Version: 1.0\r\n${body.startsWith("--b") ? 'Content-Type: multipart/mixed; boundary="b"' : "Content-Type: text/plain"}\r\n\r\n${body}`);
const withFile = `--b\r\nContent-Type: text/plain\r\n\r\nAttached.\r\n--b\r\nContent-Type: text/csv\r\nContent-Disposition: attachment; filename="quote.csv"\r\n\r\n1,2\r\n--b--\r\n`;

describe.skipIf(!h)("companies", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const missing = { code: "not_found" };
  const subjects = (a: { threads: { subject: string }[] }) => a.threads.map((t) => t.subject).sort();
  let acme = "";
  let ada = "";

  it("groups people by the domain of their address, or the name they were given", async () => {
    ada = (await team.contacts.create(james, { name: "Ada", email: "ada@acme.test", company: "Acme Ltd" })).id;
    await team.contacts.create(james, { name: "Bo", email: "bo@acme.test" });
    await team.contacts.create(james, { name: "Cy", email: "cy@gmail.com", company: "acme" });
    await team.contacts.create(james, { name: "Not them", email: "x@notacme.test" });
    await team.contacts.create(james, { name: "Not them either", email: "x@acme.test.evil.example" });
    expect(await team.companies.suggestions(james)).toEqual([
      { domain: "acme.test", name: "Acme Ltd", people: 2 },
      { domain: "acme.test.evil.example", name: "acme.test.evil.example", people: 1 },
      { domain: "notacme.test", name: "notacme.test", people: 1 },
    ]);
    expect((await team.companies.aroundContact(james, ada)).suggested).toBe("acme.test");
    acme = (await team.companies.create(james, { name: "Acme", domain: " https://www.ACME.test/about " })).id;
    const got = await team.companies.get(lena, acme);
    expect(got.company.domain).toBe("acme.test");
    expect(got.people.map((p) => p.name)).toEqual(["Ada", "Bo", "Cy"]);
    expect((await team.companies.suggestions(james)).map((s) => s.domain)).not.toContain("acme.test");
    expect(await team.companies.aroundContact(lena, ada)).toMatchObject({ company: { id: acme }, suggested: null });
  });

  it("refuses a second one with a domain, and domains anyone can have an address at", async () => {
    await expect(team.companies.create(james, { name: "Again", domain: "acme.test" })).rejects.toMatchObject({ code: "conflict" });
    await expect(team.companies.create(james, { name: "Everyone", domain: "gmail.com" })).rejects.toThrow("Anyone can have an address");
    await expect(team.companies.create(james, { name: "Wrong", domain: "acme%" })).rejects.toMatchObject({ code: "invalid" });
    const b = await team.companies.create(james, { name: "No domain" });
    await expect(team.companies.update(james, b.id, { domain: "acme.test" })).rejects.toMatchObject({ code: "conflict" });
    await team.companies.remove(james, b.id);
  });

  it("lets viewers read, and nobody in another workspace see it", async () => {
    await expect(team.companies.create(lena, { name: "Mine" })).rejects.toThrow("access");
    await expect(team.companies.update(lena, acme, { name: "Mine" })).rejects.toThrow("access");
    for (const run of [() => team.companies.get(other, acme), () => team.companies.name(other, acme), () => team.companies.update(other, acme, { name: "x" }), () => team.companies.comment(other, acme, "x"), () => team.companies.remove(other, acme), () => team.companies.aroundContact(other, ada)]) await expect(run()).rejects.toMatchObject(missing);
    expect(await team.companies.list(other)).toEqual([]);
    expect(await team.companies.suggestions(other)).toEqual([]);
    // The same domain is free there.
    const theirs = await team.companies.create(other, { name: "Acme", domain: "acme.test" });
    expect((await team.companies.get(other, theirs.id)).people).toEqual([]);
  });

  it("shows mail across everyone at the domain, without anyone's private mailbox", async () => {
    inboxes.desk = [
      eml("Ada <ada@acme.test>", "desk@us.test", "From Ada"),
      eml("Unknown <new@ACME.test>", "desk@us.test", "From someone new", withFile),
      eml("Zed <zed@else.test>", "desk@us.test, bo@acme.test", "To Bo"),
      eml("Cy <cy@gmail.com>", "desk@us.test", "From Cy"),
      eml("Mallory <m@notacme.test>", "desk@us.test", "Look-alike before"),
      eml("Mallory <m@acme.test.evil.example>", "desk@us.test", "Look-alike after"),
      eml('"ada@acme.test" <m@evil.example>', "desk@us.test", "Look-alike name"),
    ];
    inboxes.james = [eml("Ada <ada@acme.test>", "james@us.test", "Just for James", withFile.replace("quote", "secret"))];
    const server = { user: "desk", password: "hunter2-hunter2", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };
    await team.mail.addMailbox(maria, { name: "Desk", address: "desk@us.test", shared: true, server });
    await team.mail.addMailbox(james, { name: "James", address: "james@us.test", shared: false, server: { ...server, user: "james" } });
    await team.mail.check(maria);
    await team.mail.check(james);

    const shared = ["From Ada", "From Cy", "From someone new", "To Bo"];
    for (const s of [maria, lena]) {
      const { around } = await team.companies.get(s, acme);
      expect(subjects(around)).toEqual(shared);
      expect(around.attachments.map((a) => a.name)).toEqual(["quote.csv"]);
      expect(JSON.stringify(around)).not.toMatch(/Just for James|secret/);
      expect(subjects((await team.companies.aroundContact(s, ada)).around)).toEqual(["From Ada"]);
    }
    const his = (await team.companies.get(james, acme)).around;
    expect(subjects(his)).toEqual([...shared, "Just for James"].sort());
    expect(his.attachments.map((a) => a.name).sort()).toEqual(["quote.csv", "secret.csv"]);
    expect(subjects((await team.companies.aroundContact(james, ada)).around)).toEqual(["From Ada", "Just for James"]);

    const few = (await team.companies.get(maria, acme, { mail: 2 })).around;
    expect([few.threads.length, few.more]).toEqual([2, true]);
  });

  it("shows a private conversation to people it was shared with", async () => {
    const t = (await team.mail.threads(james)).find((x) => x.subject === "Just for James")!;
    const c = await team.chat.createChannel(james, { name: "acme-deal", isPrivate: true, memberIds: [maria.user.id] });
    await team.shares.share(james, { kind: "thread", id: t.id }, c.id, "See");
    expect(subjects((await team.companies.get(maria, acme)).around)).toContain("Just for James");
    expect(subjects((await team.companies.get(lena, acme)).around)).not.toContain("Just for James");
  });

  it("can be mentioned, with links both ways and only what each person may see", async () => {
    const at = mentionToken({ label: "Acme", kind: "company", id: acme });
    const task = await team.tasks.create(james, { title: "Ring them", body: `About ${at}` });
    const viaContact = await team.tasks.create(james, { title: "Ask Ada", body: mentionToken({ label: "Ada", kind: "contact", id: ada }) });
    await team.notes.create(maria, { title: "Hidden thoughts", text: at, isPrivate: true });
    await team.notes.create(maria, { title: "Meeting", text: at });
    const secret = await team.chat.createChannel(maria, { name: "quiet", isPrivate: true, memberIds: [] });
    await team.chat.post(maria, secret.id, `psst ${at}`);
    const open = await team.chat.createChannel(maria, { name: "open", isPrivate: false, memberIds: [] });
    await team.chat.post(maria, open.id, `hello ${at}`);

    const seen = (await team.companies.get(lena, acme)).around;
    expect(seen.tasks.map((t) => t.title).sort()).toEqual(["Ask Ada", "Ring them"]);
    expect(seen.others.map((t) => t.title)).toEqual(["Meeting"]);
    expect(seen.messages).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toMatch(/psst|Hidden/);
    const hers = (await team.companies.get(maria, acme)).around;
    // The third is where that private conversation was shared with them.
    expect(hers.messages).toHaveLength(3);
    expect(hers.others.map((o) => o.title).sort()).toEqual(["Hidden thoughts", "Meeting"]);
    // From the other side.
    expect((await team.tasks.get(lena, task.id)).linked).toEqual([expect.objectContaining({ kind: "company", title: "Acme", href: `/contacts/companies/${acme}` })]);
    expect((await team.companies.aroundContact(lena, ada)).around.tasks.map((t) => t.id)).toEqual([viaContact.id]);
  });

  it("shows a task whose comment mentions it, however many private things of others do", async () => {
    const at = mentionToken({ label: "Acme", kind: "company", id: acme });
    const task = await team.tasks.create(james, { title: "Only in a comment" });
    await team.tasks.comment(james, task.id, `See ${at}`);
    const titles = async () => (await team.companies.get(lena, acme)).around.tasks.map((t) => t.title);
    expect(await titles()).toContain("Only in a comment");
    const note = await team.notes.create(maria, { title: "Mine", text: at, isPrivate: true });
    await h.pool.query("insert into team_notes select (jsonb_populate_record(n, jsonb_build_object('id', 'nte_x' || i))).* from team_notes n, generate_series(1, 600) i where n.id = $1", [note.id]);
    await h.pool.query("insert into team_links (workspace_id, from_kind, from_id, to_kind, to_id, source, created_at) select $1, 'note', 'nte_x' || i, 'company', $2, 'mention', now() + interval '1 minute' from generate_series(1, 600) i", [maria.workspaceId, acme]);
    expect(await titles()).toContain("Only in a comment");
    expect((await team.companies.get(lena, acme)).around.others.map((o) => o.title)).toEqual(["Meeting"]);
    await h.pool.query("delete from team_links where from_id like 'nte_x%'");
  });

  it("dates a comment by when it was made, and a meeting that was moved by when it was", async () => {
    const co = await team.companies.create(james, { name: "Dated" });
    const at = mentionToken({ label: "Dated", kind: "company", id: co.id });
    const task = await team.tasks.create(james, { title: "Commented" });
    await team.tasks.comment(james, task.id, `See ${at}`);
    await h!.pool.query("update team_links set created_at = '2026-01-05' where to_id = $1", [co.id]);
    await team.tasks.create(james, { title: "Newer", body: at });
    const day = (n: number) => new Date(Date.UTC(2026, 1, n, 10));
    const input = { title: "Weekly", body: at, startsAt: day(2), tz: "UTC", rule: { freq: "weekly" as const, interval: 1, count: 2 } };
    const event = await team.events.create(james, { ...input, endsAt: new Date(day(2).getTime() + 3_600_000) });
    await team.events.update(james, event.id, { title: "Weekly", body: at, startsAt: day(20), endsAt: new Date(day(20).getTime() + 3_600_000), tz: "UTC" }, { scope: "this", at: day(9) });
    const { timeline } = (await team.companies.get(james, co.id)).around;
    expect(timeline.find((t) => t.title === "Commented")!.at).toEqual(new Date("2026-01-05T00:00:00Z"));
    expect(timeline.filter((t) => t.title === "Weekly").map((t) => t.at)).toContainEqual(day(20));
    expect(timeline.filter((t) => t.title === "Weekly").map((t) => t.at)).not.toContainEqual(day(9));
    await team.companies.remove(james, co.id);
  });

  it("tells long look-alike domains apart", async () => {
    const long = ["a".repeat(63), "b".repeat(63), "c".repeat(63), "testaaaaaa"].join(".");
    inboxes.desk!.push(eml(`<x@${long}>`, "desk@us.test", "Long"), eml(`<x@${long}.evil>`, "desk@us.test", "Longer"));
    await team.mail.check(maria);
    expect((await team.mail.withPeople(maria, { domain: long })).map((t) => t.subject)).toEqual(["Long"]);
    expect((await team.mail.withPeople(maria, { addresses: [`x@${long}`] })).map((t) => t.subject)).toEqual(["Long"]);
  });

  it("is found by name and domain", async () => {
    for (const q of ["Acm", "acme.te"]) expect((await team.search(lena, q)).filter((r) => r.kind === "company").map((r) => r.id)).toEqual([acme]);
    expect((await team.search(other, "acme")).map((r) => r.id)).not.toContain(acme);
    expect((await team.companies.list(lena, { q: "ACME.t" })).map((c) => c.name)).toEqual(["Acme"]);
  });

  it("shows deals and rows of other databases that link to it or its people", async () => {
    await expect(team.databases.createPipeline(lena)).rejects.toThrow("access");
    const d = await team.databases.createPipeline(james);
    expect(await team.databases.linkable(lena)).toEqual([{ id: d.id, name: "Deals" }]);
    const stage = d.fields.find((f) => f.name === "Stage")!;
    await team.databases.addRow(james, d.id, { name: "New boiler", about: { kind: "company", id: acme }, data: { [stage.id]: stage.options![1]!.id } });
    await team.databases.addRow(james, d.id, { name: "Repairs", about: { kind: "contact", id: ada } });
    const plain = await team.databases.create(james, "Plain");
    await expect(team.databases.addRow(james, plain.id, { name: "x", about: { kind: "company", id: acme } })).rejects.toThrow("no field for links");
    const { records } = (await team.companies.get(lena, acme)).around;
    expect(records.map((r) => [r.title, r.database.name, r.facts]).sort()).toEqual([
      ["New boiler", "Deals", [{ name: "Stage", value: "Proposal" }]],
      ["Repairs", "Deals", [{ name: "With", value: "Ada" }]],
    ]);
    expect(await team.databases.linkable(other)).toEqual([]);
    expect(await team.databases.facts(other, records.map((r) => r.id), { kind: "company", id: acme })).toEqual([]);
  });

  it("keeps a history, tells who it's given to, and is deleted without its people or mail", async () => {
    await team.companies.update(maria, acme, { stage: "active", ownerId: james.user.id });
    await team.companies.comment(lena, acme, "Nice people.");
    const { history, company } = await team.companies.get(lena, acme);
    expect(company).toMatchObject({ stage: "active", ownerId: james.user.id });
    expect(history.map((x) => x.type)).toEqual(["change", "change", "comment"]);
    expect((await team.inbox.list(james)).filter((x) => x.about.kind === "company").map((x) => x.type).sort()).toEqual(["assigned", "comment"]);
    await expect(team.companies.update(maria, acme, { stage: "nonsense" })).rejects.toMatchObject({ code: "invalid" });
    await expect(team.companies.update(maria, acme, { ownerId: other.user.id })).rejects.toThrow();

    await team.companies.remove(maria, acme);
    await expect(team.companies.get(maria, acme)).rejects.toMatchObject(missing);
    expect((await team.inbox.list(james)).filter((x) => x.about.kind === "company")).toEqual([]);
    expect((await team.contacts.list(james)).length).toBe(5);
    expect(subjects((await team.companies.aroundContact(maria, ada)).around)).toContain("From Ada");
  });
});
