import { afterAll, describe, expect, it } from "vitest";
import { cleanCrmView } from "../src/crm";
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
const eml = (from: string, subject: string, day = "02 Mar 2026") => Buffer.from(`Message-ID: <${++n}@test>\r\nDate: Mon, ${day} 09:00:00 +0000\r\nFrom: ${from}\r\nTo: desk@us.test\r\nSubject: ${subject}\r\n\r\nHello.`);
const bytes = (text: string) => new TextEncoder().encode(text);
const view = (v: object = {}) => cleanCrmView(v);

describe.skipIf(!h)("contacts", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const missing = { code: "not_found" };

  it("have several addresses, numbers and links, and none that another has", async () => {
    const ada = await team.contacts.create(james, { name: "Ada", emails: ["Ada@Acme.test", " ada@home.test ", "ada@acme.test"], phones: ["+44 20 7946", "0800 1"], website: "ada.test", social: ["https://social.test/@ada"] });
    expect(ada).toMatchObject({ email: "ada@acme.test", otherEmails: ["ada@home.test"], phone: "+44 20 7946", otherPhones: ["0800 1"], website: "https://ada.test/" });
    for (const emails of [["ada@home.test"], ["new@x.test", "ada@acme.test"]]) await expect(team.contacts.create(james, { name: "Copy", emails })).rejects.toMatchObject({ code: "conflict" });
    const bo = await team.contacts.create(james, { name: "Bo", email: "bo@x.test" });
    await expect(team.contacts.update(james, bo.id, { emails: ["bo@x.test", "ada@home.test"] })).rejects.toMatchObject({ code: "conflict" });
    await expect(team.contacts.update(james, bo.id, { emails: ["nonsense"] })).rejects.toMatchObject({ code: "invalid" });
    await expect(team.contacts.update(james, bo.id, { website: "javascript:alert(1)" })).rejects.toMatchObject({ code: "invalid" });
    // The way it was done before there could be more than one.
    await team.contacts.update(james, ada.id, { email: "ada@new.test", phone: "123" });
    expect((await team.contacts.get(lena, ada.id)).contact).toMatchObject({ email: "ada@new.test", otherEmails: ["ada@home.test"], phone: "123", otherPhones: ["0800 1"] });
    expect([...(await team.contacts.byEmail(lena, ["ADA@home.test", "nobody@x.test"])).keys()]).toEqual(["ada@home.test"]);
    for (const q of ["ada@home", "0800"]) expect((await team.search(lena, q)).map((r) => r.id)).toEqual([ada.id]);
    expect((await team.companies.aroundContact(lena, ada.id)).suggested).toBe("new.test");
    const home = await team.companies.create(james, { name: "Home", domain: "home.test" });
    expect((await team.companies.get(lena, home.id)).people.map((p) => p.name)).toEqual(["Ada"]);
    // Two people taking the same address at the same moment.
    const both = await Promise.allSettled([team.contacts.create(james, { name: "One", emails: ["m@x.test", "same@x.test"] }), team.contacts.create(maria, { name: "Two", emails: ["n@x.test", "same@x.test"] })]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("have fields of the team's own, and tags", async () => {
    await expect(team.crm.addField(lena, "contact", { name: "Size", type: "number" })).rejects.toThrow("access");
    const size = await team.crm.addField(james, "contact", { name: "Size", type: "number" });
    const tier = await team.crm.addField(james, "contact", { name: "Tier", type: "choice", options: ["Gold", "Silver"] });
    await expect(team.crm.addField(james, "contact", { name: "size", type: "text" })).rejects.toMatchObject({ code: "conflict" });
    await team.crm.addField(james, "company", { name: "Size", type: "text" });
    const c = await team.contacts.create(james, { name: "Cy", tags: ["VIP"], custom: { [size.id]: "5", [tier.id]: "gold" } });
    await team.contacts.update(james, c.id, { custom: { [size.id]: "" }, tags: ["vip", "New"] });
    expect((await team.contacts.get(lena, c.id)).contact).toMatchObject({ custom: { [tier.id]: "Gold" }, tags: ["VIP", "New"] });
    await expect(team.contacts.update(james, c.id, { custom: { [size.id]: "big" } })).rejects.toThrow("Size: “big” isn't a number.");
    await expect(team.contacts.update(james, c.id, { custom: { nope: "x" } })).rejects.toMatchObject(missing);
    await expect(team.crm.updateField(james, tier.id, { options: ["Silver"] })).rejects.toThrow("in use");
    await team.crm.updateField(james, tier.id, { name: "Level", options: ["Gold", "Bronze"] });
    expect((await team.crm.fields(lena, "contact")).map((f) => [f.name, f.options])).toEqual([["Size", []], ["Level", ["Gold", "Bronze"]]]);
    await expect(team.crm.removeField(other, tier.id)).rejects.toMatchObject(missing);
    await team.crm.removeField(james, tier.id);
    expect((await team.contacts.get(lena, c.id)).contact.custom).toEqual({});
    expect(await team.crm.tags(lena, "contact")).toEqual(["New", "VIP"]);
    expect([await team.crm.tags(other, "contact"), await team.crm.fields(other, "contact")]).toEqual([[], []]);
  });

  it("are narrowed down by a view, which can be saved for everyone", async () => {
    const names = async (v: object) => (await team.contacts.browse(james, view(v))).rows.map((c) => c.name);
    expect(await names({ tag: "vip" })).toEqual(["Cy"]);
    expect(await names({ q: "home.test", sort: "name" })).toEqual(["Ada"]);
    const saved = await team.crm.saveView(james, "contact", { name: "VIPs", config: view({ tag: "VIP", sort: "updated", desc: true }) });
    expect((await team.crm.views(lena, "contact")).map((v) => [v.name, v.config.tag, v.config.desc])).toEqual([["VIPs", "VIP", true]]);
    expect(await team.crm.views(lena, "company")).toEqual([]);
    await expect(team.crm.saveView(other, "contact", { id: saved.id, config: view() })).rejects.toMatchObject(missing);
    await expect(team.crm.saveView(lena, "contact", { name: "x", config: view() })).rejects.toThrow("access");
    await team.crm.removeView(maria, saved.id);
    expect(await team.crm.views(lena, "contact")).toEqual([]);
  });

  it("can be changed several at a time, saying which couldn't be", async () => {
    const [a, b] = [await team.contacts.create(james, { name: "Mass 1", tags: ["old"] }), await team.contacts.create(maria, { name: "Mass 2" })];
    await expect(team.contacts.several(lena, [a.id], { addTag: "x" })).rejects.toThrow("access");
    expect(await team.contacts.several(james, [a.id, b.id, "con_gone"], { addTag: "batch", takeTag: "OLD", stage: "active", ownerId: maria.user.id })).toEqual({ done: 2, failed: [{ id: "con_gone", name: "One that's gone", error: expect.any(String) }] });
    expect((await team.contacts.browse(lena, view({ tag: "batch", stage: "active", owner: maria.user.id }))).rows.map((c) => c.tags)).toEqual([["batch"], ["batch"]]);
    // James didn't add the second one.
    expect((await team.contacts.several(james, [a.id, b.id], { remove: true })).failed.map((f) => f.name)).toEqual(["Mass 2"]);
    await team.contacts.remove(maria, b.id);
  });

  it("tell their owner once when it's time to follow up", async () => {
    const day = (d: number) => new Date(Date.now() + d * 86_400_000);
    const on = day(3).toISOString().slice(0, 10);
    const c = await team.contacts.create(james, { name: "Fay", ownerId: maria.user.id });
    await expect(team.contacts.followUp(lena, c.id, on)).rejects.toThrow("access");
    await expect(team.contacts.followUp(james, c.id, "2020-01-01")).rejects.toMatchObject({ code: "invalid" });
    await team.contacts.followUp(james, c.id, on, "Europe/London");
    const co = await team.companies.create(james, { name: "Faraway" });
    await team.companies.followUp(james, co.id, on);
    const told = async (s: typeof maria) => (await team.inbox.list(s)).filter((i) => i.type === "followup").map((i) => i.about.title);
    expect(await team.crm.remindDue(new Date(`${on}T07:00:00Z`))).toBe(0);
    const later = new Date(`${on}T10:00:00Z`);
    // Several workers at once.
    expect((await Promise.all([1, 2, 3].map(() => team.crm.remindDue(later)))).reduce((x, y) => x + y)).toBe(2);
    expect([await told(maria), await told(james)]).toEqual([["Fay"], ["Faraway"]]);
    await team.contacts.update(james, c.id, { ownerId: james.user.id });
    expect(await team.crm.remindDue(later)).toBe(0);
    expect((await team.contacts.browse(james, view({ followUp: "set" }))).rows.map((r) => r.name)).toEqual(["Fay"]);
    // A new day is a new reminder, and taking it away is the end of it.
    await team.contacts.followUp(james, c.id, day(5).toISOString().slice(0, 10));
    expect(await team.crm.remindDue(day(7))).toBe(1);
    expect(await told(james)).toEqual(["Fay", "Faraway"]);
    await team.contacts.followUp(james, c.id, day(6).toISOString().slice(0, 10));
    await team.contacts.followUp(james, c.id, null);
    expect(await team.crm.remindDue(day(9))).toBe(0);
  });

  it("show what happened in order, without what the viewer can't see", async () => {
    inboxes.desk = [eml("Ada <ada@home.test>", "To the desk"), eml("Zed <zed@z.test>", "Someone else")];
    inboxes.james = [eml("Ada <ada@new.test>", "Just for James", "03 Mar 2026")];
    const server = { user: "desk", password: "hunter2-hunter2", imap: { host: "mail.test", port: 993, secure: true }, smtp: { host: "mail.test", port: 465, secure: true } };
    await team.mail.addMailbox(maria, { name: "Desk", address: "desk@us.test", shared: true, server });
    await team.mail.addMailbox(james, { name: "James", address: "james@us.test", shared: false, server: { ...server, user: "james" } });
    await team.mail.check(maria);
    await team.mail.check(james);
    const ada = (await team.contacts.list(james, { q: "ada" }))[0]!;
    const at = mentionToken({ label: "Ada", kind: "contact", id: ada.id });
    await team.tasks.create(james, { title: "Ring Ada", body: at });
    await team.notes.create(maria, { title: "Hidden thoughts", text: at, isPrivate: true });
    await team.notes.create(maria, { title: "Open thoughts", text: at });
    const startsAt = new Date("2026-03-05T10:00:00Z");
    await team.events.create(james, { title: "Met Ada", body: at, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), attendees: [] } as never);
    // A private file and a shared one, both named in what is said about her.
    const [{ file: hidden }, { file: open }] = [await team.files.upload(james, { name: "secret.txt", bytes: bytes("a"), home: "private" }), await team.files.upload(james, { name: "open.txt", bytes: bytes("b"), home: "shared" })];
    await team.contacts.update(james, ada.id, { about: [hidden, open].map((f) => mentionToken({ label: "File", kind: "file", id: f.id })).join(" ") });

    const titles = async (s: typeof maria) => (await team.companies.aroundContact(s, ada.id)).around;
    const his = await titles(james);
    expect(his.timeline.map((i) => i.title)).toEqual(expect.arrayContaining(["Just for James", "To the desk", "Met Ada", "Ring Ada", "Open thoughts", "secret.txt", "open.txt"]));
    expect(his.timeline.map((i) => i.at.getTime())).toEqual(his.timeline.map((i) => i.at.getTime()).sort((a, b) => b - a));
    const hers = await titles(lena);
    expect(hers.timeline.map((i) => i.title).sort()).toEqual(["Met Ada", "Open thoughts", "Ring Ada", "To the desk", "open.txt"]);
    expect(JSON.stringify(hers)).not.toMatch(/Hidden|Just for James|secret/);
    expect(hers.lastContact).toEqual(startsAt);
    // Writing about someone isn't being in touch.
    const c = await team.contacts.create(james, { name: "Quiet" });
    await team.tasks.create(james, { title: "About them", body: mentionToken({ label: "Q", kind: "contact", id: c.id }) });
    expect((await team.companies.aroundContact(lena, c.id)).around).toMatchObject({ lastContact: null, timeline: [{ title: "About them", kind: "task" }] });
  });

  it("merge into one, with both histories and nothing left dangling", async () => {
    const f = await team.crm.addField(james, "contact", { name: "Team", type: "text" });
    const keep = await team.contacts.create(james, { name: "Priya Nair", email: "p@one.test", company: "One", custom: { [f.id]: "Red" } });
    const gone = await team.contacts.create(maria, { name: "Priya  Nair", emails: ["p@two.test", "p@home2.test"], phone: "555 0100", company: "Two", role: "Boss", tags: ["VIP"], ownerId: james.user.id, about: "Likes tea.", custom: { [f.id]: "Blue" } });
    const at = (c: typeof keep) => mentionToken({ label: c.name, kind: "contact", id: c.id });
    await team.contacts.comment(lena, keep.id, "On the first");
    await team.contacts.comment(lena, gone.id, `On the second, see ${at(keep)}`);
    await team.contacts.update(maria, gone.id, { stage: "active" });
    const task = await team.tasks.create(james, { title: "Both", body: `${at(keep)} and ${at(gone)}` });
    const task2 = await team.tasks.create(james, { title: "Only the second", body: at(gone) });
    const d = await team.databases.createPipeline(james);
    const row = await team.databases.addRow(james, d.id, { name: "Big deal", about: { kind: "contact", id: gone.id } });

    expect((await team.contacts.duplicates(lena, keep.id)).map((x) => x.b.id)).toEqual([]);
    const seen = await team.contacts.compare(lena, keep.id, gone.id);
    expect(seen.result).toMatchObject({ company: "One", role: "Boss", otherEmails: ["p@two.test", "p@home2.test"] });
    for (const [s, a, b] of [[lena, keep.id, gone.id], [other, keep.id, gone.id], [james, keep.id, keep.id], [james, keep.id, "con_x"]] as const) await expect(team.contacts.merge(s, a, b)).rejects.toThrow();
    await team.contacts.merge(james, keep.id, gone.id);

    const { contact, history, linked } = await team.contacts.get(lena, keep.id);
    expect(contact).toMatchObject({ name: "Priya Nair", email: "p@one.test", otherEmails: ["p@two.test", "p@home2.test"], phone: "555 0100", company: "One", role: "Boss", tags: ["VIP"], ownerId: james.user.id, about: "Also had: Company: Two, Team: Blue\n\nLikes tea." });
    expect(history.flatMap((x) => (x.type === "comment" ? [x.row.body.slice(0, 12)] : [x.row.type]))).toEqual(["created", "created", "On the first", "On the secon", "stage", "merged"]);
    expect(linked.map((l) => l.title).sort()).toEqual(["Big deal", "Both", "Only the second"]);
    // The old address, and texts that mention it, lead to the one that's left.
    expect((await team.contacts.get(lena, gone.id)).contact.id).toBe(keep.id);
    expect((await team.tasks.get(lena, task2.id)).linked).toEqual([expect.objectContaining({ href: `/contacts/${keep.id}` })]);
    expect((await team.resolve(lena, [{ kind: "contact", id: gone.id }])).get(`contact:${gone.id}`)).toMatchObject({ title: "Priya Nair", href: `/contacts/${keep.id}` });
    expect((await team.databases.row(lena, d.id, row.id)).row.data).toEqual(expect.objectContaining({ [d.fields.find((x) => x.type === "link")!.id]: `contact:${keep.id}` }));
    // Writing the old one again still counts as the new one.
    await team.tasks.update(james, task.id, { body: "Nothing" });
    await team.tasks.update(james, task.id, { body: at(gone) });
    expect((await team.contacts.get(lena, keep.id)).linked.map((l) => l.title)).toContain("Both");
    for (const t of ["team_links where to_id = $1 or from_id", "team_comments where entity_id", "team_activity where entity_id", "team_notifications where entity_id", "team_contacts where id"]) expect((await h.pool.query(`select 1 from ${t} = $1`, [gone.id])).rowCount, t).toBe(0);

    // Merged again, the first of the three still leads to the last.
    const last = await team.contacts.create(james, { name: "Priya N" });
    await team.contacts.merge(james, last.id, keep.id);
    expect((await team.contacts.get(lena, gone.id)).contact.id).toBe(last.id);
    await team.contacts.remove(james, last.id);
    await expect(team.contacts.get(lena, gone.id)).rejects.toMatchObject(missing);
  });

  it("are found under names written another way", async () => {
    const anne = await team.contacts.create(james, { name: "Anne-Marie O'Brién" });
    const same = await team.contacts.create(james, { name: "ANNEMARIE OBrien Anne Marie" });
    const twin = await team.contacts.create(james, { name: "Obrien, Anne Marie" });
    expect((await team.contacts.duplicates(james, anne.id)).map((d) => d.b.id)).toEqual([twin.id]);
    for (const c of [anne, same, twin]) await team.contacts.remove(james, c.id);
  });

  it("keep a change made while a file is being read", async () => {
    const eve = await team.contacts.create(james, { name: "Eve Moneypenny", email: "eve@m.test" });
    const file = bytes("Name,Email,Company,Phone\nEve Moneypenny,eve@m.test,Universal,020 555 1212\nMoneypenny,eve@m.test,,020 555 1313");
    await Promise.all([
      team.contacts.update(james, eve.id, { role: "Secretary" }),
      team.contacts.importFile(james, { bytes: file, choices: { 2: { fill: eve.id }, 3: { fill: eve.id } } }),
    ]);
    expect((await team.contacts.get(james, eve.id)).contact).toMatchObject({ role: "Secretary", company: "Universal", phone: "020 555 1212", otherPhones: ["020 555 1313"] });
    await team.contacts.remove(james, eve.id);
  });

  it("come from a file, with skipped rows and likely duplicates reported", async () => {
    const zoe = await team.contacts.create(james, { name: "Zoe Quinn", email: "zoe@q.test" });
    const csv = bytes(["Name,Email,Company,Phone,Size,Shoe", "Zoë Quinn,,Quinn Ltd,020 111 2222,4,9", "Other Name,ZOE@q.test,,,,", "New Person,new@p.test,,,3,", ",,,,,1", "Bad Size,,,,huge,", "New Person,,,,,", `"Sneaky @[Maria](user:${maria.user.id})",s@p.test,,,,`].join("\n"));
    await expect(team.contacts.importFile(lena, { bytes: csv })).rejects.toThrow("access");
    const before = (await team.contacts.list(james)).length;
    const said = await team.contacts.importFile(james, { bytes: csv, preview: true });
    expect(said).toMatchObject({ added: 2, filled: 0, ignored: ["Shoe"] });
    expect(said.skipped).toEqual([{ row: 5, name: "", why: expect.stringContaining("no name") }, { row: 6, name: "Bad Size", why: expect.stringContaining("Size") }]);
    expect(said.duplicates.map((d) => [d.row, d.like.id ?? d.like.row, d.canAdd])).toEqual([[2, zoe.id, true], [3, zoe.id, false], [7, 4, true]]);
    expect((await team.contacts.list(james)).length).toBe(before);

    // Shown to be like someone else, it's asked about again rather than put on them.
    const wrong = await team.contacts.importFile(james, { bytes: csv, preview: true, choices: { 2: { fill: "con_other" } } });
    expect(wrong).toMatchObject({ filled: 0, duplicates: [{ row: 2, like: { id: zoe.id } }, { row: 3 }, { row: 7 }] });

    // One with an address that's taken can't be added whatever is asked for.
    const did = await team.contacts.importFile(james, { bytes: csv, choices: { 2: { fill: zoe.id }, 3: "add", 7: "add" } });
    expect(did).toMatchObject({ added: 3, filled: 1, duplicates: [{ row: 3 }] });
    expect((await team.contacts.list(james)).length).toBe(before + 3);
    expect((await team.contacts.get(lena, zoe.id)).contact).toMatchObject({ name: "Zoe Quinn", email: "zoe@q.test", company: "Quinn Ltd", phone: "020 111 2222" });
    expect((await team.inbox.list(maria)).filter((i) => i.type === "mention")).toEqual([]);

    // Exported and imported again, everyone is a duplicate.
    const out = await team.contacts.exportFile(lena, "vcf", view());
    const again = await team.contacts.importFile(james, { bytes: bytes(out.text), preview: true });
    expect(again.added).toBeLessThanOrEqual(2);
    expect((await team.contacts.exportFile(other, "csv", view())).text.trim().split("\n")).toHaveLength(1);
    await expect(team.contacts.importFile(james, { bytes: bytes("Colour\nred") })).rejects.toMatchObject({ code: "invalid" });
  });
});
