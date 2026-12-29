import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isFree, openStarts, readHours, showHours, type HostHours } from "../src/booking";
import { tables, type MailTransport } from "../src/server";
import type { PageInput } from "../src/server/bookings";
import { fromLocal, localInput } from "../src/time";
import { setup, type Setup } from "./helpers";

const NY = "America/New_York";
const week = (text: string) => [0, 1, 2, 3, 4, 5, 6].map((d) => (d < 5 ? readHours(text)! : []));
const host = (x: Partial<HostHours> = {}): HostHours => ({ id: "a", tz: "UTC", hours: week("09:00-12:00"), before: 0, after: 0, noticeHours: 0, busy: [], ...x });
const T = (s: string) => Date.parse(`${s}Z`);

describe("hours", () => {
  it("reads and writes them", () => {
    expect(readHours("13:30-17:00, 9:00–12.30")).toEqual([[540, 750], [810, 1020]]);
    for (const [clock, said] of [["24", "09:00-12:30, 13:30-24:00"], ["12", "9:00 AM-12:30 PM, 1:30 PM-12:00 AM"]] as const) {
      expect(showHours([[540, 750], [810, 1440]], clock)).toBe(said);
      expect(readHours(said)).toEqual([[540, 750], [810, 1440]]);
    }
    expect(readHours("12:00 AM-1:00 AM, 9am–12pm")).toEqual([[0, 60], [540, 720]]);
    expect(readHours(" ")).toEqual([]);
    for (const bad of ["9-5", "17:00-09:00", "09:00-12:00, 11:00-13:00", "09:00-25:00", "x", "09:75-10:00", "09:00-10:00-11:00", "1:00-5:00 PM", "13:00 PM-2:00 PM", "0:30 AM-2:00 AM", "5:00 PM-9:00 AM"]) expect(readHours(bad), bad).toBe(null);
  });
});

describe("open times", () => {
  // 4 January 2027 is a Monday.
  const open = (x: Partial<Parameters<typeof openStarts>[0]> = {}) => openStarts({ hosts: [host()], mode: "one", minutes: 60, tz: "UTC", from: "2027-01-04", days: 1, now: T("2027-01-01T00:00"), ...x }).map((d) => d.toISOString().slice(5, 16));

  it("fit in the hours, and clear of what's there with room around it", () => {
    expect(open()).toEqual(["01-04T09:00", "01-04T09:30", "01-04T10:00", "01-04T10:30", "01-04T11:00"]);
    expect(open({ from: "2027-01-09", days: 2 })).toEqual([]);
    const busy = [{ start: T("2027-01-04T10:00"), end: T("2027-01-04T10:30") }];
    expect(open({ hosts: [host({ busy })] })).toEqual(["01-04T09:00", "01-04T10:30", "01-04T11:00"]);
    expect(open({ hosts: [host({ busy, before: 30 })] })).toEqual(["01-04T09:00", "01-04T11:00"]);
    expect(open({ hosts: [host({ busy, after: 15 })] })).toEqual(["01-04T10:30", "01-04T11:00"]);
    expect(open({ hosts: [host({ noticeHours: 2 })], now: T("2027-01-04T08:10") })).toEqual(["01-04T10:30", "01-04T11:00"]);
  });

  it("need everyone, or anyone", () => {
    const hosts = [host({ busy: [{ start: T("2027-01-04T09:00"), end: T("2027-01-04T11:00") }] }), host({ id: "b", hours: week("09:00-10:00, 11:00-12:00") })];
    expect(open({ hosts, mode: "all" })).toEqual(["01-04T11:00"]);
    expect(open({ hosts, mode: "any" })).toEqual(["01-04T09:00", "01-04T11:00"]);
    expect(open({ hosts: [], mode: "all" })).toEqual([]);
  });

  it("keep to each person's own clock, on days the clocks change too", () => {
    // New York goes forward on Sunday 14 March 2027.
    const ny = host({ tz: NY, hours: [0, 1, 2, 3, 4, 5, 6].map(() => readHours("01:00-04:00")!) });
    const local = openStarts({ hosts: [ny], mode: "one", minutes: 30, tz: NY, from: "2027-03-14", days: 1, now: 0 }).map((d) => localInput(d, NY).slice(11));
    expect(local).toEqual(["01:00", "01:30", "03:00", "03:30"]);
    expect(isFree(host({ tz: "Asia/Kathmandu" }), T("2027-01-04T03:15"), T("2027-01-04T04:15"), 0)).toBe(true);
    expect(isFree(host({ tz: "Asia/Kathmandu" }), T("2027-01-04T03:00"), T("2027-01-04T04:00"), 0)).toBe(false);
  });
});

const sent: Parameters<MailTransport["send"]>[] = [];
const h = (await setup({ verify: async () => {}, receive: async () => {}, look: async () => {}, change: async () => [], send: async (...a) => void sent.push(a) })) as Setup;

describe.skipIf(!h)("booking pages", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const now = new Date("2027-01-01T00:00Z");
  const hours = { tz: "UTC", hours: week("09:00-12:00"), bufferBefore: 0, bufferAfter: 0, noticeHours: 0 };
  const at1 = (port: number) => ({ host: "mail.firm.test", port, secure: true });
  const server = { user: "u", password: "p", imap: at1(993), smtp: at1(465) };
  let box = "";
  let n = 0;
  const input = (x: Partial<PageInput> = {}): PageInput => ({ title: "Intro call", slug: `intro-${++n}`, mode: "one", durations: [30, 60], daysAhead: 60, tz: "UTC", mailboxId: box, ...x });
  const times = async (slug: string, from = "2027-01-04", minutes = 60) => (await team.bookings.openTimes(slug, { minutes, from, days: 1 }, now)).map((d) => d.toISOString().slice(11, 16));
  const at = (s: string) => new Date(`${s}Z`);
  const book = (slug: string, when: string, x: object = {}) => team.bookings.book(slug, { minutes: 60, startsAt: at(when), name: "Ada Guest", email: "ada@out.test", ...x }, now);
  const event = (s: typeof maria, title: string, from: string, to: string, x: object = {}) => team.events.create(s, { title, startsAt: at(from), endsAt: at(to), attendees: [s.user.id], ...x });

  beforeAll(async () => {
    if (!h) return;
    box = await team.mail.addMailbox(maria, { name: "Work", address: "maria@firm.test", shared: false, server });
  });

  it("offers nothing until someone sets their hours", async () => {
    const p = await team.bookings.savePage(maria, null, input());
    expect(await times(p.slug)).toEqual([]);
    expect((await team.bookings.pages(maria)).find((x) => x.id === p.id)!.problem).toContain("set their hours");
    await team.bookings.setAvailability(maria, hours);
    expect(await times(p.slug)).toEqual(["09:00", "09:30", "10:00", "10:30", "11:00"]);
    await expect(team.bookings.setAvailability(lena, hours)).rejects.toThrow();
    await expect(team.bookings.setAvailability(maria, { ...hours, hours: [[[5, 1]]] as never })).rejects.toThrow("9:00 AM-12:30 PM");
  });

  it("never offers a busy time, or says why", async () => {
    const p = await team.bookings.savePage(maria, null, input({ slug: "busy" }));
    await event(maria, "Secret merger", "2027-01-05T09:00", "2027-01-05T10:00", { isPrivate: true });
    await event(james, "Team lunch", "2027-01-05T10:00", "2027-01-05T10:30", { attendees: [maria.user.id] });
    await event(james, "Not Maria's", "2027-01-05T11:00", "2027-01-05T12:00");
    expect(await times("busy", "2027-01-05")).toEqual(["10:30", "11:00"]);
    // A repeating one, with one time moved.
    const weekly = await event(maria, "Standing", "2027-01-06T09:00", "2027-01-06T11:00", { repeat: { freq: "weekly", every: 1, count: 4 } });
    await team.events.update(maria, weekly.id, { title: "Standing", startsAt: at("2027-01-13T11:00"), endsAt: at("2027-01-13T12:00"), attendees: [maria.user.id] }, { scope: "this", at: at("2027-01-13T09:00") });
    expect(await times("busy", "2027-01-06")).toEqual(["11:00"]);
    expect(await times("busy", "2027-01-13")).toEqual(["09:00", "09:30", "10:00"]);
    // From a connected calendar, all day.
    await h.db.insert(tables.events).values({ id: "evt_ext", workspaceId: maria.workspaceId, title: "Holiday", startsAt: at("2027-01-07T00:00"), endsAt: at("2027-01-08T00:00"), allDay: true, ownerId: maria.user.id, uid: "x", createdBy: maria.user.id });
    expect(await times("busy", "2027-01-07")).toEqual([]);
    const said = JSON.stringify([await team.bookings.publicPage("busy"), await team.bookings.openTimes("busy", { minutes: 30, from: "2027-01-04", days: 10 }, now)]);
    expect(said).not.toMatch(/merger|lunch|Standing|Holiday|evt_|usr_|example\.test|firm\.test/);
    expect(Object.keys(await team.bookings.publicPage("busy")).sort()).toEqual(["durations", "intro", "lastDay", "location", "questions", "title", "tz", "with"]);
    await expect(book(p.slug, "2027-01-05T09:00")).rejects.toMatchObject({ code: "conflict", message: "That time has just been taken. Choose another." });
  });

  it("books, invites the guest with a calendar file, and tells the host", async () => {
    await team.bookings.savePage(maria, null, input({ slug: "book-me", location: "Room 2" }));
    sent.length = 0;
    const out = await book("Book-Me", "2027-01-11T09:00", { note: `Hi @[x](user:${james.user.id})` });
    expect(out).toEqual({ title: "Intro call", with: ["Maria Okonkwo"], startsAt: at("2027-01-11T09:00"), endsAt: at("2027-01-11T10:00"), location: "Room 2" });
    await team.mail.deliver();
    const raw = Buffer.from(sent[0]!.at(-1) as Uint8Array).toString();
    expect(sent).toHaveLength(1);
    expect(raw).toContain("ada@out.test");
    expect(raw).toContain("METHOD:REQUEST");
    expect(raw).toContain("20270111T090000Z");
    // What a stranger wrote isn't mailed on from here.
    expect(raw).not.toContain("Hi @");
    const [e] = (await team.events.between(maria, at("2027-01-11T00:00"), at("2027-01-12T00:00"))).filter((x) => x.title.startsWith("Intro call"));
    expect(e).toMatchObject({ title: "Intro call: Ada Guest", attendees: [maria.user.id] });
    expect((await team.events.get(maria, e!.id)).guests).toMatchObject([{ email: "ada@out.test", name: "Ada Guest", status: "asked" }]);
    expect(await team.bookings.of(lena, e!.id)).toEqual({ page: "Intro call", note: `Hi @ [x](user:${james.user.id})`, answers: [], missed: false, cancelled: false });
    await expect(team.bookings.of(other, e!.id)).rejects.toThrow();
    expect((await team.inbox.list(maria)).filter((x) => x.type === "booked")).toMatchObject([{ excerpt: "Ada Guest booked Intro call" }]);
    expect((await team.inbox.list(james)).some((x) => x.entityId === e!.id)).toBe(false);
    expect(await times("book-me", "2027-01-11")).toEqual(["10:00", "10:30", "11:00"]);
  });

  it("gives a time to one of several who want it at once, across pages", async () => {
    await team.bookings.savePage(maria, null, input({ slug: "race-a" }));
    await team.bookings.savePage(maria, null, input({ slug: "race-b" }));
    const all = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => book(i % 2 ? "race-a" : "race-b", "2027-01-12T10:00", { email: `g${i}@out.test` })));
    expect(all.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    for (const r of all) if (r.status === "rejected") expect(r.reason).toMatchObject({ code: "conflict" });
  });

  it("takes turns, or needs everyone", async () => {
    await expect(team.bookings.savePage(maria, null, input({ mode: "any", hosts: [maria.user.id, james.user.id] }))).rejects.toThrow("until they've set their hours");
    await team.bookings.setAvailability(james, { ...hours, hours: week("09:00-11:00") });
    await team.bookings.savePage(maria, null, input({ slug: "turns", mode: "any", hosts: [maria.user.id, james.user.id] }));
    const got = [];
    for (const t of ["2027-01-18T09:00", "2027-01-18T10:00", "2027-01-19T09:00", "2027-01-19T09:00"]) got.push((await book("turns", t)).with[0]);
    expect(got).toEqual(["Maria Okonkwo", "James Reyes", "Maria Okonkwo", "James Reyes"]);
    await expect(book("turns", "2027-01-19T09:00")).rejects.toMatchObject({ code: "conflict" });
    expect((await team.inbox.list(james)).filter((x) => x.type === "invited" && x.excerpt.startsWith("Intro"))).toEqual([]);
    expect((await team.bookings.publicPage("turns")).with).toEqual([]);

    const p = await team.bookings.savePage(maria, null, input({ slug: "together", mode: "all", hosts: [maria.user.id, james.user.id] }));
    expect(await times("together", "2027-01-25")).toEqual(["09:00", "09:30", "10:00"]);
    expect((await book("together", "2027-01-25T09:00")).with).toEqual(["Maria Okonkwo", "James Reyes"]);
    await team.bookings.clearAvailability(james);
    expect(await times("together", "2027-01-26")).toEqual([]);
    expect(await times("turns", "2027-01-26")).toHaveLength(5);
    await team.bookings.leavePage(james, p.id);
    await expect(team.bookings.publicPage("together")).rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses what isn't offered, and rubbish", async () => {
    await team.bookings.savePage(maria, null, input({ slug: "strict", daysAhead: 10 }));
    const no = (x: object, when = "2027-01-04T09:00") => expect(book("strict", when, x)).rejects;
    await no({ minutes: 45 }).toThrow("lengths offered");
    await no({ email: "a@x.test, b@x.test" }).toThrow("one email");
    await no({ email: "nope" }).toThrow("isn't an email address");
    await no({ name: " " }).toThrow();
    for (const name of ["Win at evil.com", "http://x", "a@b"]) await no({ name }).toThrow("address or link");
    await no({}, "2027-01-04T09:10").toMatchObject({ code: "conflict" });
    await no({}, "2027-01-04T18:00").toMatchObject({ code: "conflict" });
    await no({}, "2027-01-20T09:00").toMatchObject({ code: "conflict" });
    await no({}, "2026-12-01T09:00").toMatchObject({ code: "conflict" });
    await no({ email: "maria@firm.test" }).toThrow("can't be a guest");
    expect(await times("strict", "2027-01-20")).toEqual([]);
    await expect(team.bookings.publicPage("nowhere")).rejects.toMatchObject({ code: "not_found" });
  });

  it("is its owner's to change, and admins' to close", async () => {
    const jb = await team.mail.addMailbox(james, { name: "J", address: "james@firm.test", shared: false, server });
    const p = await team.bookings.savePage(james, null, input({ slug: "james", mailboxId: jb }));
    await expect(team.bookings.savePage(maria, p.id, input({ slug: "james" }))).rejects.toThrow("Only the person");
    await expect(team.bookings.savePage(maria, null, input({ slug: "james" }))).rejects.toMatchObject({ code: "conflict" });
    await expect(team.bookings.savePage(maria, null, input({ mailboxId: jb }))).rejects.toThrow();
    await expect(team.bookings.savePage(maria, null, input({ slug: "a b" }))).rejects.toThrow("letters, digits");
    await expect(team.bookings.setOpen(other, p.id, false)).rejects.toMatchObject({ code: "not_found" });
    await team.bookings.setOpen(maria, p.id, false);
    await expect(team.bookings.publicPage("james")).rejects.toMatchObject({ code: "not_found" });
    await expect(team.bookings.setOpen(maria, p.id, true)).rejects.toThrow();
    await team.bookings.removePage(maria, p.id);
    expect((await team.bookings.pages(james)).some((x) => x.id === p.id)).toBe(false);
  });
});
