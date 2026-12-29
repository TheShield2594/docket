import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { byDay, readHours, readSpecial, showSpecial, stretches } from "../src/booking";
import type { MailTransport } from "../src/server";
import type { PageInput } from "../src/server/bookings";
import { setup, type Setup } from "./helpers";

const sent: { to: string[]; raw: string }[] = [];
const transport: MailTransport = { verify: async () => {}, receive: async () => {}, look: async () => {}, change: async () => [], send: async (_c, _a, envelope, raw) => void sent.push({ to: envelope.to, raw: Buffer.from(raw).toString() }) };
const h = (await setup(transport, undefined, undefined, undefined, undefined, undefined, undefined, { push: null, mail: null, baseUrl: "https://team.test", secret: "s".repeat(32) })) as Setup;
const at = (s: string) => new Date(`${s}Z`);

it("reads and writes days with hours of their own", () => {
  expect(readSpecial("2027-05-04 10:00-12:00\n\n2027-05-05 off\n2027-05-06")).toEqual({ "2027-05-04": [[600, 720]], "2027-05-05": [], "2027-05-06": [] });
  expect(showSpecial({ "2027-05-05": [], "2027-05-04": [[600, 720]] }, "24")).toBe("2027-05-04 10:00-12:00\n2027-05-05 off");
  const said = showSpecial({ "2027-05-05": [], "2027-05-04": [[600, 720]] }, "12");
  expect([said, readSpecial(said)]).toEqual(["2027-05-04 10:00 AM-12:00 PM\n2027-05-05 off", { "2027-05-04": [[600, 720]], "2027-05-05": [] }]);
  for (const bad of ["tomorrow off", "2027-02-30 off", "2027-05-04 10-12", "2027-05-04 off\n2027-05-04 off"]) expect(readSpecial(bad), bad).toBeNull();
});

it("cuts free time at each midnight", () => {
  const free = Array.from({ length: 96 }, (_, i) => new Date(Date.parse("2027-01-04T12:00Z") + i * 1_800_000));
  expect([...byDay(stretches(free, 30), "UTC")]).toEqual([["2027-01-04", [["12:00", "24:00"]]], ["2027-01-05", [["00:00", "24:00"]]], ["2027-01-06", [["00:00", "12:00"]]]]);
});

describe.skipIf(!h)("events with colleagues", () => {
  afterAll(() => h?.drop());
  const { team, maria, james, lena, other } = h ?? ({} as Setup);
  const make = (s: typeof maria, title: string, from: string, to: string, x: object = {}) => team.events.create(s, { title, startsAt: at(from), endsAt: at(to), tz: "UTC", ...x });
  const day = async (s: typeof maria, d: string) => (await team.events.between(s, at(`${d}T00:00`), at(`${d}T23:59`))).map((e) => [e.title, e.answer]);
  const people = async (id: string, when?: string) => Object.fromEntries((await team.events.get(maria, id, when ? at(when) : undefined)).people.map((p) => [p.id, p.status]));

  it("are answered by those asked, for one time or all, and asked again when they move", async () => {
    const e = await make(maria, "Plan", "2027-02-01T10:00", "2027-02-01T11:00", { attendees: [maria.user.id, james.user.id, lena.user.id], repeat: { freq: "weekly", every: 1, count: 4 } });
    expect(await people(e.id)).toEqual({ [maria.user.id]: "accepted", [james.user.id]: "asked", [lena.user.id]: "asked" });
    await team.events.answer(james, e.id, "accepted", { all: true });
    await team.events.answer(james, e.id, "declined", { at: at("2027-02-08T10:00") });
    // A viewer can say whether they're coming, too.
    await team.events.answer(lena, e.id, "tentative", { all: true });
    expect(await people(e.id, "2027-02-08T10:00")).toMatchObject({ [james.user.id]: "declined", [lena.user.id]: "tentative" });
    expect(await people(e.id, "2027-02-15T10:00")).toMatchObject({ [james.user.id]: "accepted" });
    expect(await day(james, "2027-02-08")).toEqual([["Plan", "declined"]]);
    expect((await team.inbox.list(maria)).filter((n) => n.type === "answered").map((n) => n.excerpt)).toContain("Lena Park might come: Plan");
    await expect(team.events.answer(other, e.id, "accepted")).rejects.toThrow("doesn't exist");
    await expect(team.events.answer(james, e.id, "perhaps")).rejects.toThrow("yes, no or maybe");
    await expect(team.events.answer(james, e.id, "toString")).rejects.toThrow("yes, no or maybe");
    await expect(team.events.answer(james, e.id, "accepted", { at: at("2027-02-09T10:00") })).rejects.toThrow("any more");

    // One time moves: only that one is asked about again.
    const one = await team.events.move(maria, e.id, { startsAt: at("2027-02-15T14:00"), endsAt: at("2027-02-15T15:00") }, { scope: "this", at: at("2027-02-15T10:00") });
    expect(await people(one.id)).toMatchObject({ [james.user.id]: "asked", [maria.user.id]: "accepted" });
    expect(await people(e.id, "2027-02-22T10:00")).toMatchObject({ [james.user.id]: "accepted" });
    await team.events.answer(james, one.id, "accepted");
    expect(await people(one.id)).toMatchObject({ [james.user.id]: "accepted" });
    // Whoever made it and said no to a time is coming again once they move it.
    await team.events.answer(maria, e.id, "declined", { at: at("2027-02-08T10:00") });
    const back = await team.events.move(maria, e.id, { startsAt: at("2027-02-08T14:00"), endsAt: at("2027-02-08T15:00") }, { scope: "this", at: at("2027-02-08T10:00") });
    expect(await people(back.id)).toMatchObject({ [maria.user.id]: "accepted" });
    // A new title doesn't ask again. A new time for all of them does.
    const { event } = await team.events.get(maria, e.id, at("2027-02-22T10:00"));
    await team.events.update(maria, e.id, { title: "Plan B", startsAt: event.startsAt, endsAt: event.endsAt, attendees: event.attendees }, { at: event.at! });
    expect(await people(e.id, "2027-02-22T10:00")).toMatchObject({ [james.user.id]: "accepted" });
    await team.events.move(maria, e.id, { startsAt: at("2027-02-22T12:00"), endsAt: at("2027-02-22T13:00") }, { at: at("2027-02-22T10:00") });
    expect(await people(e.id, "2027-02-22T12:00")).toMatchObject({ [james.user.id]: "asked", [maria.user.id]: "accepted" });
    await expect(team.events.answer(maria, (await make(james, "Not hers", "2027-02-02T10:00", "2027-02-02T11:00")).id, "accepted")).rejects.toThrow("aren't asked");
  });

  it("move without losing anything else about them", async () => {
    const e = await make(maria, "Keep", "2027-02-03T10:00", "2027-02-03T11:00", { body: "Agenda", location: "Room 1", attendees: [james.user.id] });
    await team.events.move(james, e.id, { startsAt: at("2027-02-04T09:00"), endsAt: at("2027-02-04T10:30") });
    expect((await team.events.get(maria, e.id)).event).toMatchObject({ title: "Keep", body: "Agenda", location: "Room 1", attendees: [james.user.id], startsAt: at("2027-02-04T09:00"), endsAt: at("2027-02-04T10:30") });
    await expect(team.events.move(lena, e.id, { startsAt: at("2027-02-04T09:00"), endsAt: at("2027-02-04T10:00") })).rejects.toThrow();
  });

  it("keep what someone else saves while they're being moved", async () => {
    for (let i = 0; i < 5; i++) {
      const e = await make(maria, "Both", "2027-02-05T10:00", "2027-02-05T11:00", { body: "Old" });
      await Promise.all([
        team.events.move(maria, e.id, { startsAt: at("2027-02-05T14:00"), endsAt: at("2027-02-05T15:00") }),
        team.events.revise(james, e.id, (now) => ({ title: now.title, body: "New", startsAt: now.startsAt, endsAt: now.endsAt, attendees: now.attendees })),
      ]);
      expect((await team.events.get(maria, e.id)).event).toMatchObject({ body: "New", startsAt: at("2027-02-05T14:00") });
      await team.events.remove(maria, e.id);
    }
  });

  it("turn the days they repeat on with them, and can last all day", async () => {
    const starts = async (title: string) => (await team.events.between(maria, at("2027-06-01T00:00"), at("2027-06-30T00:00"))).filter((e) => e.title === title).map((e) => e.startsAt.toISOString().slice(5, 16));
    // 1 June 2027 is a Tuesday. Asked for on Mondays and Thursdays, it starts on the first of those.
    const e = await make(maria, "Twice", "2027-06-01T09:00", "2027-06-01T10:00", { repeat: { freq: "weekly", every: 1, days: [0, 3], count: 4 } });
    expect(await starts("Twice")).toEqual(["06-03T09:00", "06-07T09:00", "06-10T09:00", "06-14T09:00"]);
    await team.events.move(maria, e.id, { startsAt: at("2027-06-08T11:00"), endsAt: at("2027-06-08T12:00") }, { at: at("2027-06-07T09:00") });
    expect(await starts("Twice")).toEqual(["06-04T11:00", "06-08T11:00", "06-11T11:00", "06-15T11:00"]);
    await team.events.move(maria, e.id, { startsAt: at("2027-06-12T11:00"), endsAt: at("2027-06-12T12:00") }, { scope: "following", at: at("2027-06-11T11:00") });
    expect(await starts("Twice")).toEqual(["06-04T11:00", "06-08T11:00", "06-12T11:00", "06-16T11:00"]);

    const m = await make(maria, "Third", "2027-05-20T09:00", "2027-05-20T10:00", { repeat: { freq: "monthly", every: 1, on: "weekday" } });
    expect(await starts("Third")).toEqual(["06-17T09:00"]);
    await team.events.move(maria, m.id, { startsAt: at("2027-05-21T09:00"), endsAt: at("2027-05-21T10:00") }, { at: at("2027-05-20T09:00") });
    expect(await starts("Third")).toEqual(["06-18T09:00"]);

    const d = await make(maria, "Away", "2027-06-21T00:00", "2027-06-23T00:00", { allDay: true, repeat: { freq: "yearly", every: 1 } });
    expect(d).toMatchObject({ allDay: true, tz: "UTC" });
    await expect(make(maria, "Bad", "2027-06-21T09:00", "2027-06-22T00:00", { allDay: true })).rejects.toThrow("midnight");
    expect((await team.events.between(maria, at("2030-06-01T00:00"), at("2030-07-01T00:00"))).filter((x) => x.title === "Away")).toHaveLength(1);
  });

  it("remind each person once, when they want it", async () => {
    const reminders = async (s: typeof maria) => (await team.inbox.list(s)).filter((n) => n.type === "reminder").map((n) => `${n.about.title} ${n.excerpt}`);
    const e = await make(maria, "Soon", "2027-03-01T10:00", "2027-03-01T11:00", { attendees: [maria.user.id, james.user.id, lena.user.id], location: "Room 2" });
    await make(maria, "Named nobody", "2027-03-01T10:00", "2027-03-01T11:00");
    await make(maria, "All day", "2027-03-01T00:00", "2027-03-02T00:00", { allDay: true, attendees: [maria.user.id] });
    await team.events.saveSettings(james, { remind: 60, remindSynced: true, shareBusy: false, tz: "Europe/Paris" });
    await team.events.answer(lena, e.id, "declined");
    expect(await team.events.remind(at("2027-03-01T08:59"))).toBe(0);
    expect(await team.events.remind(at("2027-03-01T09:00"))).toBe(1);
    expect(await reminders(james)).toEqual(["Soon Mon 11:00 AM (Europe/Paris), Room 2"]);
    expect(await team.events.remind(at("2027-03-01T09:51"))).toBe(2);
    expect(await team.events.remind(at("2027-03-01T09:52"))).toBe(0);
    expect((await reminders(maria)).sort()).toEqual(["Named nobody Mon 10:00 AM (UTC)", "Soon Mon 10:00 AM (UTC), Room 2"]);
    expect(await reminders(lena)).toEqual([]);
    // Moved, it's a new time to be reminded of. Unless they'd rather not.
    await team.events.setReminder(maria, e.id, null);
    expect((await team.events.get(maria, e.id)).reminder).toEqual({ minutes: null });
    await team.events.move(maria, e.id, { startsAt: at("2027-03-01T15:00"), endsAt: at("2027-03-01T16:00") });
    expect(await team.events.remind(at("2027-03-01T14:55"))).toBe(2);
    expect(await reminders(maria)).toHaveLength(2);
    await team.events.setReminder(maria, e.id, undefined);
    expect((await team.events.get(maria, e.id)).reminder).toBeNull();
    // One time that gets its own title is still the same time.
    const r = await make(maria, "Daily", "2027-03-03T10:00", "2027-03-03T11:00", { repeat: { freq: "daily", every: 1, count: 2 } });
    expect(await team.events.remind(at("2027-03-03T09:55"))).toBe(1);
    await team.events.update(maria, r.id, { title: "Daily, renamed", startsAt: at("2027-03-03T10:00"), endsAt: at("2027-03-03T11:00") }, { scope: "this", at: at("2027-03-03T10:00") });
    expect(await team.events.remind(at("2027-03-03T09:56"))).toBe(0);
    // Long after, nobody hears about what they missed.
    await make(maria, "Missed", "2027-03-02T10:00", "2027-03-02T11:00");
    expect(await team.events.remind(at("2027-03-02T10:20"))).toBe(0);
    await expect(team.events.saveSettings(james, { remind: 7, remindSynced: true, shareBusy: false, tz: "UTC" })).rejects.toThrow("Choose one");
  });

  it("find a time everyone has, saying only when people are taken", async () => {
    await make(james, "Open thing", "2027-04-05T09:00", "2027-04-05T12:00", { attendees: [james.user.id] });
    await make(james, "Secret thing", "2027-04-05T13:00", "2027-04-05T15:00", { isPrivate: true });
    await make(maria, "Hers", "2027-04-05T12:00", "2027-04-05T13:00", { attendees: [maria.user.id], isPrivate: true });
    const ask = () => team.bookings.teamTimes(maria, { people: [maria.user.id, james.user.id], minutes: 60, from: "2027-04-05", days: 1, tz: "UTC" }, at("2027-04-01T00:00"));
    const free = async () => (await ask()).free.map((d) => d.toISOString().slice(11, 16));
    const got = await ask();
    expect(got.people.map((p) => [p.id, p.busy.length, p.partly])).toEqual([[maria.user.id, 1, false], [james.user.id, 1, true]]);
    expect(await free()).toEqual(["13:00", "13:30", "14:00", "14:30", "15:00", "15:30", "16:00"]);
    await team.events.saveSettings(james, { remind: null, remindSynced: true, shareBusy: true, tz: "UTC" });
    expect(await free()).toEqual(["15:00", "15:30", "16:00"]);
    expect(JSON.stringify(await ask())).not.toMatch(/thing|evt_/);
    await expect(team.bookings.teamTimes(maria, { people: [other.user.id], minutes: 60, from: "2027-04-05", days: 1, tz: "UTC" })).rejects.toThrow();
    await expect(team.bookings.teamTimes(maria, { people: Array.from({ length: 21 }, (_, i) => `u${i}`), minutes: 60, from: "2027-04-05", days: 1, tz: "UTC" })).rejects.toThrow("20 people at most");
  });

  describe("bookings", () => {
    const now = at("2027-05-01T00:00");
    const week = [0, 1, 2, 3, 4, 5, 6].map(() => readHours("09:00-12:00")!);
    let box = "";
    const page = (slug: string, x: Partial<PageInput> = {}) => team.bookings.savePage(maria, null, { title: "Call", slug, mode: "one", durations: [60], daysAhead: 60, tz: "UTC", mailboxId: box, ...x });
    const book = (slug: string, when: string, x: object = {}) => team.bookings.book(slug, { minutes: 60, startsAt: at(when), name: "Ada Guest", email: "ada@out.test", ...x }, now);
    const open = async (slug: string, from: string) => (await team.bookings.openTimes(slug, { minutes: 60, from, days: 1 }, now)).map((d) => d.toISOString().slice(11, 16));
    const link = async (to = "ada@out.test") => {
      await team.mail.deliver();
      const raw = sent.filter((m) => m.to.includes(to)).at(-1)!.raw.replace(/=\r\n/g, "");
      return /https:\/\/team\.test\/book\/change\/([\w-]+)/.exec(raw)?.[1];
    };
    beforeAll(async () => {
      if (!h) return;
      const server = { host: "mail.firm.test", port: 993, secure: true };
      box = await team.mail.addMailbox(maria, { name: "Work", address: "maria@firm.test", shared: false, server: { user: "u", password: "p", imap: server, smtp: { ...server, port: 465 } } });
      await team.bookings.setAvailability(maria, { tz: "UTC", hours: week, bufferBefore: 0, bufferAfter: 0, noticeHours: 0, special: { "2027-05-10": [], "2027-05-11": [[600, 660]] } });
    });

    it("keep to single days' hours, a daily limit, and the page's questions", async () => {
      await page("limits", { perDay: 1, questions: [{ question: "What about?", needed: true }, { question: "Phone", needed: false }] });
      expect(await open("limits", "2027-05-10")).toEqual([]);
      expect(await open("limits", "2027-05-11")).toEqual(["10:00"]);
      expect((await team.bookings.publicPage("limits")).questions).toHaveLength(2);
      await expect(book("limits", "2027-05-12T09:00")).rejects.toThrow("What about?");
      await expect(book("limits", "2027-05-12T09:00", { answers: ["Acme", "123"], asked: ["Company", "Phone"] })).rejects.toThrow("have just changed");
      await book("limits", "2027-05-12T09:00", { answers: ["Work", ""], asked: ["What about?", "Phone"] });
      expect(await open("limits", "2027-05-12")).toEqual([]);
      await expect(book("limits", "2027-05-12T11:00", { answers: ["Work"] })).rejects.toMatchObject({ code: "conflict" });
      const [b] = await team.bookings.booked(maria, false, now);
      expect(b).toMatchObject({ page: "Call", name: "Ada Guest", email: "ada@out.test", answers: [{ question: "What about?", answer: "Work" }], missed: false });
      expect(await team.bookings.booked(james, false, now)).toEqual([]);
      await expect(team.bookings.setMissed(maria, b!.id, true, now)).rejects.toThrow("has started");
      await team.bookings.setMissed(maria, b!.id, true, at("2027-05-13T00:00"));
      await expect(team.bookings.setMissed(james, b!.id, false, at("2027-05-13T00:00"))).rejects.toThrow("isn't one of your");
      expect((await team.bookings.booked(maria, true, at("2027-05-13T00:00")))[0]).toMatchObject({ id: b!.id, missed: true });
      await expect(page("many", { perDay: 0.5 })).rejects.toThrow("whole number");
    });

    it("are moved and cancelled by their guest, by the link only they are sent", async () => {
      const p = await page("change-me");
      await book("change-me", "2027-05-17T09:00");
      const token = (await link())!;
      expect(token).toBeTruthy();
      expect(await team.bookings.guestBooking(token, now)).toMatchObject({ title: "Call", with: ["Maria Okonkwo"], state: "booked", move: { minutes: 60 } });
      const times = async () => (await team.bookings.guestTimes(token, { from: "2027-05-17", days: 1 }, now)).map((d) => d.toISOString().slice(11, 16));
      // Half an hour later overlaps only with itself.
      expect(await times()).toEqual(["09:30", "10:00", "10:30", "11:00"]);
      await book("change-me", "2027-05-17T11:00", { email: "bo@out.test" });
      expect(await times()).toEqual(["09:30", "10:00"]);
      await expect(team.bookings.guestMove(token, at("2027-05-17T11:00"), now)).rejects.toMatchObject({ code: "conflict" });
      await team.bookings.guestMove(token, at("2027-05-17T09:30"), now);
      await team.mail.deliver();
      const raw = sent.at(-1)!.raw;
      expect(raw).toContain("20270517T093000Z");
      expect(raw).toContain("as you asked");
      expect(await link()).toBe(token);
      expect((await team.inbox.list(maria)).some((n) => n.type === "booked" && n.excerpt === "Ada Guest moved Call")).toBe(true);

      // Someone the host invites as well doesn't get the link.
      const { id } = (await team.bookings.booked(maria, false, now)).find((b) => b.startsAt.getTime() === at("2027-05-17T09:30").getTime())!;
      const { event } = await team.events.get(maria, id);
      await team.events.update(maria, id, { title: event.title, startsAt: event.startsAt, endsAt: event.endsAt, attendees: event.attendees, guests: "ada@out.test, cy@out.test" });
      expect(await link("cy@out.test")).toBeUndefined();

      // Closed, it can still be cancelled, but not moved.
      await team.bookings.setOpen(maria, p.id, false);
      expect((await team.bookings.guestBooking(token, now)).move).toBeNull();
      await expect(team.bookings.guestMove(token, at("2027-05-18T09:00"), now)).rejects.toMatchObject({ code: "not_found" });
      await team.bookings.guestCancel(token, now);
      await team.bookings.setOpen(maria, p.id, true);
      await team.mail.deliver();
      expect(sent.at(-1)!.raw).toContain("METHOD:CANCEL");
      expect((await team.bookings.guestBooking(token, now)).state).toBe("cancelled");
      expect((await team.events.get(maria, id)).event.title).toBe("Cancelled: Call: Ada Guest");
      expect(await open("change-me", "2027-05-17")).toEqual(["09:00", "09:30", "10:00"]);
      await expect(team.bookings.guestCancel(token, now)).rejects.toThrow("is cancelled");
      for (const bad of ["x", "a".repeat(32), `${token}a`]) await expect(team.bookings.guestBooking(bad, now)).rejects.toMatchObject({ code: "not_found" });
      const mails = sent.length;
      await team.events.remove(maria, id);
      await team.mail.deliver();
      expect(sent.length).toBe(mails);
      await expect(team.bookings.guestBooking(token, now)).rejects.toMatchObject({ code: "not_found" });
    });

    it("keep to the daily limit when two guests with different hosts book at once", async () => {
      await team.bookings.setAvailability(james, { tz: "UTC", hours: week, bufferBefore: 0, bufferAfter: 0, noticeHours: 0 });
      await page("one-a-day", { perDay: 1, mode: "any", hosts: [maria.user.id, james.user.id] });
      const tokens: string[] = [];
      for (const [i, day] of ["2027-06-21", "2027-06-22", "2027-06-23"].entries()) {
        const got = await Promise.allSettled(["09:00", "11:00"].map((t, j) => book("one-a-day", `${day}T${t}`, { email: `r${i}${j}@out.test` })));
        expect(got.filter((r) => r.status === "fulfilled")).toHaveLength(1);
        // Either of them can be first.
        tokens.push((await link(`r${i}${got.findIndex((r) => r.status === "fulfilled")}@out.test`))!);
      }
      // Two bookings on different days, both moved to the same empty one.
      const moves = await Promise.allSettled(tokens.slice(0, 2).map((t, j) => team.bookings.guestMove(t, at(`2027-06-24T${j ? "11:00" : "09:00"}`), now)));
      expect(moves.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    });

    it("stay cancelled when they're moved at the same moment, and nobody is reminded of them", async () => {
      await page("both");
      for (let i = 0; i < 4; i++) {
        const day = `2027-06-2${5 + i}`;
        await book("both", `${day}T09:00`, { email: `both${i}@out.test` });
        const token = (await link(`both${i}@out.test`))!;
        const [cancelled] = await Promise.allSettled([team.bookings.guestCancel(token, now), team.bookings.guestMove(token, at(`${day}T11:00`), now)]);
        expect(cancelled.status).toBe("fulfilled");
        expect((await team.bookings.guestBooking(token, now)).state).toBe("cancelled");
        const [e] = (await team.events.between(maria, at(`${day}T00:00`), at(`${day}T23:00`))).filter((x) => x.title.includes("Ada"));
        expect(e).toMatchObject({ title: "Cancelled: Call: Ada Guest", answer: "declined" });
        await team.events.update(maria, e!.id, { title: e!.title, startsAt: e!.startsAt, endsAt: e!.endsAt, attendees: [] });
        expect(await team.events.remind(e!.startsAt)).toBe(0);
      }
    });

    it("can't be changed by their guest once they've started", async () => {
      await page("late");
      await book("late", "2027-05-20T09:00", { email: "di@out.test" });
      const token = (await link("di@out.test"))!;
      const after = at("2027-05-20T09:10");
      expect(await team.bookings.guestBooking(token, after)).toMatchObject({ state: "over", move: null });
      await expect(team.bookings.guestCancel(token, after)).rejects.toThrow("started already");
    });
  });
});
