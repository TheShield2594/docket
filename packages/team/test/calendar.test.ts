import ICAL from "ical.js";
import { simpleParser } from "mailparser";
import { afterAll, describe, expect, it } from "vitest";
import { describeRule, fromRule, repeatProblem, times, toRule, type Repeat } from "../src/repeat";
import { type EventItem, type MailTransport } from "../src/server";
import { readAnswers, writeInvitation } from "../src/server/ics";
import { fromLocal, localInput } from "../src/time";
import { setup, type Setup } from "./helpers";

const NY = "America/New_York";
const starts = (local: string, tz: string, r: Repeat) => times(fromLocal(local, tz), tz, toRule(r, tz, fromLocal(local, tz)));

describe("repeating", () => {
  it("keeps to the clock when the clocks change", () => {
    // New York: forward on 14 March 2027, back on 7 November 2027.
    const all = starts("2027-03-01T10:00", NY, { freq: "weekly", every: 1, until: "2027-11-30" });
    expect(new Set(all.map((d) => localInput(d, NY).slice(11)))).toEqual(new Set(["10:00"]));
    expect(all.slice(0, 3).map((d) => d.toISOString())).toEqual(["2027-03-01T15:00:00.000Z", "2027-03-08T15:00:00.000Z", "2027-03-15T14:00:00.000Z"]);
    expect(localInput(all.at(-1)!, NY)).toBe("2027-11-29T10:00");
  });
  it("handles times the clock skips or shows twice", () => {
    expect(starts("2027-03-13T02:30", NY, { freq: "daily", every: 1, count: 3 }).map((d) => localInput(d, NY))).toEqual(["2027-03-13T02:30", "2027-03-14T03:30", "2027-03-15T02:30"]);
    expect(fromLocal("2027-11-07T01:30", NY).toISOString()).toBe("2027-11-07T05:30:00.000Z");
  });
  it("skips months that don't have the day", () => {
    expect(starts("2027-01-31T09:00", "UTC", { freq: "monthly", every: 1, count: 4 }).map((d) => d.toISOString().slice(0, 10))).toEqual(["2027-01-31", "2027-03-31", "2027-05-31", "2027-07-31"]);
  });
  it("gives the same answers for part of the time", () => {
    const [rule, start] = [toRule({ freq: "daily", every: 2, count: 300 }, NY), fromLocal("2027-01-01T23:30", NY)];
    const [from, to] = [Date.parse("2027-06-01T00:00Z"), Date.parse("2027-07-01T00:00Z")];
    expect(times(start, NY, rule, from, to)).toEqual(times(start, NY, rule).filter((d) => d.getTime() >= from && d.getTime() <= to));
  });
  it("reads its own rules back, and says what they mean", () => {
    const r = { freq: "weekly", every: 2, until: "2027-06-30", count: undefined } as const;
    expect(fromRule(toRule(r, NY), NY)).toEqual(r);
    expect(describeRule(toRule(r, NY), fromLocal("2027-03-01T10:00", NY), NY)).toBe("Every 2 weeks on Monday, until 30 June 2027");
  });
  it("repeats on several weekdays, by the weekday of the month, and every year", () => {
    const days = (local: string, r: Repeat) => starts(local, NY, r).map((d) => localInput(d, NY).slice(0, 10));
    expect(days("2027-03-04T10:00", { freq: "weekly", every: 1, days: [1, 3], count: 4 })).toEqual(["2027-03-04", "2027-03-09", "2027-03-11", "2027-03-16"]);
    expect(days("2027-03-04T10:00", { freq: "weekly", every: 2, days: [1, 3], count: 4 })).toEqual(["2027-03-04", "2027-03-16", "2027-03-18", "2027-03-30"]);
    expect(days("2027-01-21T10:00", { freq: "monthly", every: 1, on: "weekday", count: 3 })).toEqual(["2027-01-21", "2027-02-18", "2027-03-18"]);
    expect(days("2027-01-28T10:00", { freq: "monthly", every: 1, on: "last", count: 4 })).toEqual(["2027-01-28", "2027-02-25", "2027-03-25", "2027-04-29"]);
    expect(days("2028-02-29T10:00", { freq: "yearly", every: 1, count: 2 })).toEqual(["2028-02-29", "2032-02-29"]);
    expect(days("2027-03-04T10:00", { freq: "yearly", every: 1, until: "2029-12-31" })).toEqual(["2027-03-04", "2028-03-04", "2029-03-04"]);
    const say = (local: string, r: Repeat) => describeRule(toRule(r, NY, fromLocal(local, NY)), fromLocal(local, NY), NY);
    expect(say("2027-03-04T10:00", { freq: "weekly", every: 1, days: [1, 3] })).toBe("Every week on Tuesday and Thursday");
    expect(say("2027-01-21T10:00", { freq: "monthly", every: 1, on: "weekday", count: 3 })).toBe("Every month on the third Thursday, 3 times");
    expect(say("2027-01-28T10:00", { freq: "monthly", every: 2, on: "last" })).toBe("Every 2 months on the last Thursday");
    expect(say("2027-03-04T10:00", { freq: "yearly", every: 1 })).toBe("Every year on 4 March");
    for (const r of [{ freq: "weekly", every: 1, days: [1, 3], count: 4, until: undefined }, { freq: "monthly", every: 1, on: "last", count: 2, until: undefined }] as Repeat[]) expect(fromRule(toRule(r, NY, fromLocal("2027-01-28T10:00", NY)), NY)).toEqual(r);
  });
  it("goes on for years when nothing says it stops, and answers quickly for part of that", () => {
    const [start, rule] = [fromLocal("2027-01-04T09:00", NY), toRule({ freq: "daily", every: 1 }, NY)];
    expect(rule).toBe("FREQ=DAILY");
    expect(times(start, NY, rule).at(-1)!.getUTCFullYear()).toBe(2037);
    const from = Date.parse("2034-06-01T00:00Z");
    expect(times(start, NY, rule, from, from + 3 * 86_400_000).length).toBe(3);
  });
  it("refuses rules that make no sense", () => {
    const start = fromLocal("2027-03-01T10:00", NY);
    const bad = (r: Partial<Repeat>) => repeatProblem(start, NY, { freq: "daily", every: 1, ...r });
    expect(bad({})).toBeNull();
    expect(bad({ count: 3, until: "2027-04-01" })).toContain("once");
    expect(bad({ freq: "weekly", days: [1, 3], count: 3 })).toContain("one of the days");
    expect(bad({ freq: "weekly", days: [], count: 3 })).toContain("Choose which days");
    expect(bad({ freq: "monthly", on: "last", count: 3 })).toContain("last Monday");
    expect(repeatProblem(fromLocal("2027-03-29T10:00", NY), NY, { freq: "monthly", every: 1, on: "weekday" })).toContain("fifth Monday");
    expect(bad({ count: 731 })).toContain("730");
    expect(bad({ until: "2027-02-28" })).toContain("on or after");
    expect(bad({ until: "2040-01-01" })).toContain("earlier last day");
    expect(bad({ count: 5, every: 0.5 })).toContain("whole number");
    expect(bad({ freq: "monthly", every: 99, count: 700 })).toContain("50 years");
    expect(bad({ until: "2027-03-01" })).toBeNull();
    expect(bad({ until: "2029-02-27" })).toBeNull();
    expect(bad({ until: "2029-02-28" })).toContain("earlier last day");
  });
});

/** Reads an invitation the way another calendar would, using only what's in the file. */
function readElsewhere(ics: string) {
  const cal = new ICAL.Component(ICAL.parse(ics) as never);
  const zone = cal.getFirstSubcomponent("vtimezone");
  const tz = zone ? new ICAL.Timezone(zone) : null;
  const utc = (t: ICAL.Time) => {
    const at = t.clone();
    if (tz && at.zone !== ICAL.Timezone.utcTimezone) at.zone = tz;
    return new Date(at.toUnixTime() * 1000);
  };
  return { cal, utc, events: cal.getAllSubcomponents("vevent").map((v) => new ICAL.Event(v)) };
}
function expand(ics: string): Date[] {
  const { utc, events } = readElsewhere(ics);
  const it = events[0]!.iterator();
  const out: Date[] = [];
  for (let t = it.next(); t && out.length < 1000; t = it.next()) out.push(utc(t));
  return out;
}

describe("invitations as files", () => {
  const base = { method: "REQUEST" as const, uid: "u@docket", sequence: 0, organiser: { name: "Ada", address: "a@x.test" }, guest: { name: "Bo", address: "b@y.test" }, now: new Date() };
  const text = { title: "T", body: "", location: "", status: "asked" as const };

  it("mean the same times to another calendar, in every kind of zone", () => {
    for (const tz of ["UTC", NY, "Europe/London", "Asia/Kolkata", "Australia/Lord_Howe", "Pacific/Auckland", "Africa/Casablanca", "America/Santiago"])
      for (const r of [{ freq: "weekly", every: 1, count: 120 }, { freq: "monthly", every: 1, until: "2029-12-31" }, { freq: "daily", every: 3, count: 200 }, { freq: "weekly", every: 2, days: [0, 2, 6], count: 90 }, { freq: "monthly", every: 1, on: "last", count: 40 }, { freq: "yearly", every: 1, count: 6 }] as Repeat[]) {
        const startsAt = fromLocal("2027-01-31T10:00", tz);
        const rule = toRule(r, tz, startsAt);
        const ics = writeInvitation({ ...base, tz, repeating: true, events: [{ ...text, startsAt, endsAt: new Date(startsAt.getTime() + 3_600_000), rule }] });
        expect(expand(ics).map((d) => d.toISOString()), `${tz} ${rule}`).toEqual(times(startsAt, tz, rule).map((d) => d.toISOString()));
      }
  });

  it("keep awkward text in its place", () => {
    const title = 'Lunch; with, "Ada"\\ and\r\nATTENDEE:mailto:evil@x.test';
    const body = `${"é🎉".repeat(60)}\nEND:VEVENT\nline`;
    const ics = writeInvitation({ ...base, guest: { name: 'Bo":mailto:x\r\nX-EVIL:1', address: "b@y.test" }, tz: "UTC", repeating: false, events: [{ ...text, title, body, startsAt: new Date(0), endsAt: new Date(1000) }] });
    expect(ics.split("\r\n").every((l) => Buffer.byteLength(l) <= 75)).toBe(true);
    const { events, cal } = readElsewhere(ics);
    expect(cal.getAllSubcomponents("vevent")).toHaveLength(1);
    expect(events[0]!.summary).toBe(title.replace("\r\n", "\n"));
    expect(events[0]!.description).toBe(body);
    expect(events[0]!.attendees).toHaveLength(1);
    expect(ics).not.toMatch(/^X-EVIL/m);
  });

  it("answers are read however the other calendar writes them", () => {
    const file = (x: string) => `BEGIN:VCALENDAR\r\nMETHOD:REPLY\r\nBEGIN:VTIMEZONE\r\nTZID:Romance Standard Time\r\nEND:VTIMEZONE\r\nBEGIN:VEVENT\r\nUID:u@docket\r\nSEQUENCE:2\r\nDTSTAMP:20270101T000000Z\r\n${x}\r\nBEGIN:VALARM\r\nUID:no\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR`;
    const [a] = readAnswers(file('ATTENDEE;CN="Bo; B: C";X-NUM=0;PARTSTAT=ACCEPT\r\n ED:MAILTO:Bo@Y.test\r\nRECURRENCE-ID;TZID="Romance Standard Time":20270301T100000'));
    expect(a).toMatchObject({ uid: "u@docket", sequence: 2, attendee: "bo@y.test", status: "accepted" });
    expect(a!.slot!(NY).toISOString()).toBe("2027-03-01T15:00:00.000Z");
    expect(readAnswers(file("ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:bo@y.test"))).toEqual([]);
    expect(readAnswers(file("ATTENDEE;PARTSTAT=ACCEPTED:mailto:bo@y.test").replace("REPLY", "REQUEST"))).toEqual([]);
    expect(readAnswers("not a calendar")).toEqual([]);
    // Made to be slow to read.
    const start = Date.now();
    expect(readAnswers("BEGIN:A\n".repeat(60_000))).toEqual([]);
    expect(readAnswers(`BEGIN:VCALENDAR\nBEGIN:${"A".repeat(250_000)}\n${"A:\n".repeat(80_000)}`)).toEqual([]);
    readAnswers(`BEGIN:VCALENDAR\nMETHOD:REPLY\nBEGIN:VEVENT\n${"ATTENDEE;PARTSTAT=ACCEPTED:x\n".repeat(16_000)}UID:u\nEND:VEVENT\nEND:VCALENDAR`);
    expect(Date.now() - start).toBeLessThan(500);
  });
});

/** An outside guest: gets mail, keeps a calendar, and answers from it. */
const post = { out: [] as { to: string[]; raw: Buffer }[], inbox: [] as string[] };
const transport: MailTransport = {
  look: async () => {},
  change: async (_c, _a, changes) => changes.map(() => null),
  verify: async () => {},
  async receive(_c, _a, cursor, each) {
    for (const [i, raw] of post.inbox.entries()) if (i + 1 > cursor.lastUid) await each({ uid: i + 1, source: Buffer.from(raw), envelope: { from: "", subject: "", messageId: "", date: new Date() } }, "1");
  },
  async send(_c, _a, envelope, raw) {
    post.out.push({ to: envelope.to, raw });
  },
};
async function lastFor(address: string) {
  const m = post.out.filter((x) => x.to.includes(address)).at(-1);
  if (!m) throw new Error(`Nothing for ${address}`);
  const mail = await simpleParser(m.raw);
  const part = mail.attachments.find((a) => a.contentType === "text/calendar")!;
  return { mail, raw: m.raw.toString(), ics: part.content.toString(), ...readElsewhere(part.content.toString()) };
}
let n = 0;
async function answer(address: string, partstat: string, o: { ics?: string; from?: string; at?: Date; slot?: number } = {}) {
  const got = await lastFor(address);
  const { events } = o.ics ? readElsewhere(o.ics) : got;
  const e = events[0]!;
  const lines = [`UID:${e.uid}`, `SEQUENCE:${e.sequence}`, `DTSTAMP:${(o.at ?? new Date(Date.now() + ++n)).toISOString().replace(/\.\d+|[-:]/g, "")}`];
  const rid = o.slot === undefined ? e.component.getFirstProperty("recurrence-id")?.toICALString() : `RECURRENCE-ID:${new Date(o.slot).toISOString().replace(/\.\d+|[-:]/g, "")}`;
  if (rid) lines.push(rid);
  const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "METHOD:REPLY", "BEGIN:VEVENT", ...lines, `ATTENDEE;PARTSTAT=${partstat}:mailto:${address}`, "END:VEVENT", "END:VCALENDAR"].join("\r\n");
  post.inbox.push([`From: ${o.from ?? address}`, "To: desk@team.test", `Subject: ${partstat}: event`, `Message-ID: <r${post.inbox.length}@y.test>`, `In-Reply-To: ${got.mail.messageId}`, "MIME-Version: 1.0", 'Content-Type: multipart/alternative; boundary="b"', "", "--b", "Content-Type: text/plain", "", partstat, "--b", 'Content-Type: text/calendar; method=REPLY; charset="utf-8"', "Content-Transfer-Encoding: base64", "", Buffer.from(ics).toString("base64"), "--b--", ""].join("\r\n"));
}

const h = (await setup(transport)) as Setup;
describe.skipIf(!h)("the calendar", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena } = h ?? ({} as Setup);
  const all = () => team.events.between(lena, new Date("2027-01-01T00:00Z"), new Date("2028-01-01T00:00Z"));
  const of = async (title: RegExp) => (await all()).filter((e) => title.test(e.title));
  const show = (es: EventItem[]) => es.map((e) => `${localInput(e.startsAt, NY)} ${e.title}`);
  const input = (title: string, local: string, x: object = {}) => ({ title, startsAt: fromLocal(local, NY), endsAt: new Date(fromLocal(local, NY).getTime() + 3_600_000), tz: NY, ...x });
  const weekly = (count: number) => ({ repeat: { freq: "weekly" as const, every: 1, count } });

  it("shows a weekly 10:00 at 10:00 either side of a clock change", async () => {
    await team.events.create(maria, input("Stand-up", "2027-03-08T10:00", weekly(3)));
    expect(show(await of(/Stand-up/))).toEqual(["2027-03-08T10:00 Stand-up", "2027-03-15T10:00 Stand-up", "2027-03-22T10:00 Stand-up"]);
  });

  it("changes one time and leaves the others alone", async () => {
    const e = await team.events.create(maria, input("One", "2027-03-08T10:00", weekly(4)));
    const second = (await of(/^One/))[1]!;
    const { id } = await team.events.update(james, e.id, input("One, moved", "2027-03-16T14:00"), { scope: "this", at: second.at! });
    expect(id).not.toBe(e.id);
    expect(show(await of(/^One/))).toEqual(["2027-03-08T10:00 One", "2027-03-16T14:00 One, moved", "2027-03-22T10:00 One", "2027-03-29T10:00 One"]);
    // An old link to that time finds it where it is now.
    expect((await team.events.get(lena, e.id, second.at!)).event.id).toBe(id);
    // Changing all of them keeps what was changed on that one.
    await team.events.update(maria, e.id, input("One", "2027-03-08T11:00", { location: "Room 2" }), { scope: "all", at: fromLocal("2027-03-08T10:00", NY) });
    const now = await of(/^One/);
    expect(show(now)).toEqual(["2027-03-08T11:00 One", "2027-03-16T14:00 One, moved", "2027-03-22T11:00 One", "2027-03-29T11:00 One"]);
    expect(now.map((x) => x.location)).toEqual(Array(4).fill("Room 2"));
    // The one that moved can be deleted by itself.
    await team.events.remove(maria, id);
    expect(show(await of(/^One/))).toHaveLength(3);
    await expect(team.events.get(lena, e.id, fromLocal("2027-03-15T11:00", NY))).rejects.toThrow("any more");
  });

  it("changes this time and all later ones", async () => {
    const e = await team.events.create(maria, input("Split", "2027-03-01T10:00", weekly(6)));
    await team.events.update(maria, e.id, input("Split special", "2027-03-29T10:00"), { scope: "this", at: fromLocal("2027-03-29T10:00", NY) });
    await team.events.remove(maria, e.id, { scope: "this", at: fromLocal("2027-03-22T10:00", NY) });
    const now = await team.events.update(maria, e.id, input("Split later", "2027-03-16T15:00", { repeat: { freq: "weekly", every: 1, count: 6 } }), { scope: "following", at: fromLocal("2027-03-15T10:00", NY) });
    expect(now.id).not.toBe(e.id);
    expect(show(await of(/^Split/))).toEqual(["2027-03-01T10:00 Split", "2027-03-08T10:00 Split", "2027-03-16T15:00 Split later", "2027-03-30T15:00 Split special", "2027-04-06T15:00 Split later"]);
    await team.events.remove(maria, now.id, { scope: "following", at: fromLocal("2027-03-30T15:00", NY) });
    expect(show(await of(/^Split/))).toHaveLength(3);
    await team.events.remove(maria, e.id, { scope: "all" });
    expect(show(await of(/^Split/))).toEqual(["2027-03-16T15:00 Split later"]);
  });

  it("moves the last day along, starts and stops repeating, and checks who may", async () => {
    const e = await team.events.create(maria, input("Until", "2027-05-03T10:00", { repeat: { freq: "weekly", every: 1, until: "2027-05-19" } }));
    await team.events.update(maria, e.id, input("Until", "2027-05-06T10:00", { repeat: { freq: "weekly", every: 1, until: "2027-05-19", count: undefined } }), { at: fromLocal("2027-05-03T10:00", NY) });
    expect(show(await of(/^Until/))).toEqual(["2027-05-06T10:00 Until", "2027-05-13T10:00 Until", "2027-05-20T10:00 Until"]);
    await team.events.update(maria, e.id, input("Until", "2027-05-13T10:00", { repeat: null }), { at: fromLocal("2027-05-13T10:00", NY) });
    expect(show(await of(/^Until/))).toEqual(["2027-05-13T10:00 Until"]);
    await expect(team.events.update(lena, e.id, input("Until", "2027-05-13T10:00"))).rejects.toThrow();
    await expect(team.events.remove(james, e.id)).rejects.toThrow();
  });

  let box = "";
  const guest = async (id: string, at?: Date) => (await team.events.get(maria, id, at)).guests.map((g) => `${g.email} ${g.status}`);
  const send = () => team.mail.deliver();
  const sync = () => team.mail.receiveAll();

  it("invites a guest outside, who accepts from their own calendar", async () => {
    const server = { host: "mail.team.test", port: 993, secure: true };
    box = await team.mail.addMailbox(maria, { name: "Desk", address: "desk@team.test", shared: false, server: { user: "desk", password: "p", imap: server, smtp: server } });
    const local = await team.mail.addMailbox(maria, { name: "In", address: "in@team.internal", shared: false });
    await expect(team.events.create(maria, input("G", "2027-06-01T10:00", { guests: "bo@y.test", mailboxId: local }))).rejects.toThrow("only reaches people on this platform");
    await expect(team.events.create(maria, input("G", "2027-06-01T10:00", { guests: "bo@y.test" }))).rejects.toThrow("Choose the mailbox");
    await expect(team.events.create(james, input("G", "2027-06-01T10:00", { guests: "bo@y.test", mailboxId: box }))).rejects.toThrow("can't see it");

    const e = await team.events.create(maria, input("Review", "2027-06-01T10:00", { guests: "Bo <bo@y.test>\ncy@z.test", mailboxId: box, body: "See @[Plan](note:not_1)" }));
    await send();
    const got = await lastFor("bo@y.test");
    expect(got.raw).toMatch(/Content-Type: text\/calendar;[^]*method=REQUEST/i);
    expect(got.mail.text).toContain("Tuesday, 1 June 2027 at 10:00 AM (America/New York)");
    expect(got.events[0]!.description).toBe("See Plan");
    expect(got.utc(got.events[0]!.startDate)).toEqual(e.startsAt);
    expect(got.raw).not.toContain("cy@z.test");

    await answer("bo@y.test", "ACCEPTED");
    await sync();
    expect(await guest(e.id)).toEqual(["bo@y.test accepted", "cy@z.test asked"]);
    const inbox = await team.inbox.list(maria);
    expect(inbox.some((i) => i.type === "answered" && i.excerpt === "Bo accepted: Review")).toBe(true);
    expect(inbox.some((i) => i.type === "mail")).toBe(false);

    // Someone else can't answer for a guest, and an older answer doesn't undo a newer one.
    await answer("cy@z.test", "ACCEPTED", { from: "bo@y.test" });
    await answer("bo@y.test", "DECLINED", { at: new Date(Date.now() - 60_000) });
    await sync();
    expect(await guest(e.id)).toEqual(["bo@y.test accepted", "cy@z.test asked"]);

    // A new title keeps the answer; a new time asks again, and answers to the old time don't count.
    await team.events.update(maria, e.id, input("Review 2", "2027-06-01T10:00"));
    expect(await guest(e.id)).toEqual(["bo@y.test accepted", "cy@z.test asked"]);
    await send();
    const old = (await lastFor("bo@y.test")).ics;
    expect(old).toContain("PARTSTAT=ACCEPTED");
    await team.events.update(maria, e.id, input("Review 2", "2027-06-02T10:00"));
    expect(await guest(e.id)).toEqual(["bo@y.test asked", "cy@z.test asked"]);
    await send();
    await answer("bo@y.test", "ACCEPTED", { ics: old });
    await sync();
    expect(await guest(e.id)).toEqual(["bo@y.test asked", "cy@z.test asked"]);
    const moved = await lastFor("bo@y.test");
    expect(moved.events[0]!.uid).toBe(got.events[0]!.uid);
    expect(moved.events[0]!.sequence).toBeGreaterThan(got.events[0]!.sequence);

    // James can't reach the mailbox, so can't leave guests with the wrong time.
    await expect(team.events.update(james, e.id, input("Review 3", "2027-06-03T10:00"))).rejects.toThrow("mailbox you don't use");

    // Taken off the list, then the event is deleted: each hears it's cancelled.
    await team.events.update(maria, e.id, input("Review 2", "2027-06-02T10:00", { guests: "bo@y.test" }));
    await send();
    expect((await lastFor("cy@z.test")).cal.getFirstPropertyValue("method")).toBe("CANCEL");
    expect((await lastFor("bo@y.test")).cal.getFirstPropertyValue("method")).toBe("REQUEST");
    await team.events.remove(maria, e.id);
    await send();
    expect((await lastFor("bo@y.test")).events[0]!.component.getFirstPropertyValue("status")).toBe("CANCELLED");
  });

  it("tells former guests nothing new when an event is made private", async () => {
    const e = await team.events.create(maria, input("Review", "2027-06-01T10:00", { guests: "bo@y.test", mailboxId: box, body: "Public agenda" }));
    await send();
    await team.events.update(maria, e.id, input("My own", "2027-06-01T10:00", { guests: "", isPrivate: true, body: "My private worries" }));
    await send();
    const got = await lastFor("bo@y.test");
    expect(got.cal.getFirstPropertyValue("method")).toBe("CANCEL");
    expect(got.ics).toContain("Public agenda");
    expect(post.out.filter((x) => x.raw.toString().includes("worries") || x.raw.toString().includes("My own"))).toEqual([]);
    expect(got.ics).not.toMatch(/worries|My own/);
    await team.events.remove(maria, e.id);
  });

  it("keeps guests right through changes to a repeating event", async () => {
    const e = await team.events.create(maria, input("Class", "2027-03-01T10:00", { ...weekly(5), guests: "bo@y.test", mailboxId: box }));
    await send();
    const got = await lastFor("bo@y.test");
    const at = (local: string) => fromLocal(local, NY);
    expect(expand(got.ics)).toEqual((await of(/^Class/)).map((x) => x.startsAt));
    await answer("bo@y.test", "ACCEPTED");
    await answer("bo@y.test", "DECLINED", { slot: at("2027-03-22T10:00").getTime() });
    await sync();
    expect(await guest(e.id, at("2027-03-22T10:00"))).toEqual(["bo@y.test declined"]);
    expect(await guest(e.id, at("2027-03-15T10:00"))).toEqual(["bo@y.test accepted"]);

    await expect(team.events.update(maria, e.id, input("Class", "2027-03-15T12:00", { guests: "" }), { scope: "this", at: at("2027-03-15T10:00") })).rejects.toThrow("every time");
    const one = await team.events.update(maria, e.id, input("Class", "2027-03-15T12:00", { guests: "bo@y.test" }), { scope: "this", at: at("2027-03-15T10:00") });
    await send();
    const single = await lastFor("bo@y.test");
    expect(single.events).toHaveLength(1);
    expect(single.utc(single.events[0]!.recurrenceId as ICAL.Time)).toEqual(at("2027-03-15T10:00"));
    expect(single.utc(single.events[0]!.startDate)).toEqual(at("2027-03-15T12:00"));
    expect(await guest(one.id)).toEqual(["bo@y.test asked"]);
    await answer("bo@y.test", "TENTATIVE");
    await sync();
    expect(await guest(one.id)).toEqual(["bo@y.test tentative"]);
    expect(await guest(e.id, at("2027-03-08T10:00"))).toEqual(["bo@y.test accepted"]);

    await team.events.remove(maria, e.id, { scope: "this", at: at("2027-03-08T10:00") });
    await send();
    const cancelled = await lastFor("bo@y.test");
    expect(cancelled.cal.getFirstPropertyValue("method")).toBe("CANCEL");
    expect(cancelled.utc(cancelled.events[0]!.recurrenceId as ICAL.Time)).toEqual(at("2027-03-08T10:00"));

    // The rest from the 22nd becomes a new event; the old one ends before it.
    const later = await team.events.update(maria, e.id, input("Class B", "2027-03-22T09:00"), { scope: "following", at: at("2027-03-22T10:00") });
    const before = post.out.length;
    await send();
    const files = await Promise.all(post.out.slice(before).map(async (m) => (await simpleParser(m.raw)).attachments[0]!.content.toString()));
    expect(files).toHaveLength(2);
    expect(files.map((f) => expand(f).map((d) => localInput(d, NY)))).toEqual(expect.arrayContaining([["2027-03-01T10:00", "2027-03-15T10:00"], ["2027-03-22T09:00", "2027-03-29T09:00"]]));
    expect(await guest(later.id)).toEqual(["bo@y.test asked"]);
    expect(show(await of(/^Class/))).toEqual(["2027-03-01T10:00 Class", "2027-03-15T12:00 Class", "2027-03-22T09:00 Class B", "2027-03-29T09:00 Class B"]);
  });

  it("keeps the latest answer, and hears answers about times changed before anyone was invited", async () => {
    const at = (local: string) => fromLocal(local, NY);
    const e = await team.events.create(maria, input("Late", "2027-10-04T10:00", weekly(4)));
    const one = await team.events.update(maria, e.id, input("Late", "2027-10-11T12:00"), { scope: "this", at: at("2027-10-11T10:00") });
    await team.events.update(maria, e.id, input("Late", "2027-10-04T10:00", { guests: "bo@y.test", mailboxId: box }), { scope: "all", at: at("2027-10-04T10:00") });
    await send();
    const slot = at("2027-10-11T10:00").getTime();
    const later = Date.now() - 60_000;
    await answer("bo@y.test", "ACCEPTED", { slot, at: new Date(later - 30_000) });
    await sync();
    expect(await guest(one.id)).toEqual(["bo@y.test accepted"]);
    await answer("bo@y.test", "ACCEPTED", { slot, at: new Date(later) });
    await answer("bo@y.test", "DECLINED", { slot, at: new Date(later - 10_000) });
    await sync();
    expect(await guest(one.id)).toEqual(["bo@y.test accepted"]);
    // Splitting it off starts the numbering again for that part.
    const part = await team.events.update(maria, e.id, input("Late B", "2027-10-11T12:00"), { scope: "following", at: at("2027-10-11T10:00") });
    await send();
    await answer("bo@y.test", "DECLINED", { slot: at("2027-10-18T12:00").getTime() });
    await sync();
    expect(await guest(part.id, at("2027-10-18T12:00"))).toEqual(["bo@y.test declined"]);
  });

  it("keeps a removed time removed when the event moves over a clock change", async () => {
    const at = (local: string) => fromLocal(local, NY);
    const daily = { repeat: { freq: "daily" as const, every: 1, count: 4 } };
    // On 14 March 2027 clocks go from 02:00 to 03:00, so 02:30 happens at 03:30.
    for (const scope of ["all", "following"] as const) {
      const e = await team.events.create(maria, input(`Night ${scope}`, "2027-03-12T02:30", daily));
      await team.events.remove(maria, e.id, { scope: "this", at: at("2027-03-14T03:30") });
      const from = scope === "all" ? "12" : "13";
      await team.events.update(maria, e.id, input(`Night ${scope}`, `2027-03-${from}T03:30`), { scope, at: at(`2027-03-${from}T02:30`) });
      expect(show(await of(new RegExp(`^Night ${scope}`))).map((x) => x.slice(0, 16))).toEqual([scope === "all" ? "2027-03-12T03:30" : "2027-03-12T02:30", "2027-03-13T03:30", "2027-03-15T03:30"]);
    }
  });

  it("changes them all when every earlier time was removed", async () => {
    const at = (local: string) => fromLocal(local, NY);
    const e = await team.events.create(maria, input("Shrunk", "2027-11-01T10:00", weekly(3)));
    await team.events.remove(maria, e.id, { scope: "this", at: at("2027-11-01T10:00") });
    const now = await team.events.update(maria, e.id, input("Shrunk", "2027-11-08T11:00"), { scope: "following", at: at("2027-11-08T10:00") });
    expect(now.id).toBe(e.id);
    expect(show(await of(/^Shrunk/))).toEqual(["2027-11-08T11:00 Shrunk", "2027-11-15T11:00 Shrunk"]);
  });

  it("lets go of guests when the mailbox is removed, until another is chosen", async () => {
    const e = await team.events.create(maria, input("Orphan", "2027-08-01T10:00", { guests: "bo@y.test", mailboxId: box }));
    await send();
    const uid = (await lastFor("bo@y.test")).events[0]!.uid;
    await team.mail.removeMailbox(maria, box);
    expect(await guest(e.id)).toEqual(["bo@y.test asked"]);
    await expect(team.events.update(maria, e.id, input("Orphan", "2027-08-02T10:00"))).rejects.toThrow("Choose the mailbox");
    const server = { host: "mail.team.test", port: 993, secure: true };
    box = await team.mail.addMailbox(maria, { name: "Desk", address: "desk2@team.test", shared: false, server: { user: "desk", password: "p", imap: server, smtp: server } });
    await team.events.update(maria, e.id, input("Orphan", "2027-08-02T10:00", { mailboxId: box }));
    await send();
    expect((await lastFor("bo@y.test")).events[0]!.uid).not.toBe(uid);
  });
});
