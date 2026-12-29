import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mentionToken } from "../src/text/index";
import { setup, type Setup } from "./helpers";

const h = await setup();
const at = (x: string) => new Date(`${x}:00Z`);
describe.skipIf(!h)("team calendars, templates and several reminders", () => {
  const { team, maria, james, lena, other } = (h ?? {}) as Setup;
  type Who = typeof maria;
  afterAll(() => h?.drop());
  let support = "";
  beforeAll(async () => {
    support = await team.teamCalendars.save(maria, null, { name: "Support", colour: "teal", everyone: false, members: [maria.user.id, lena.user.id] });
  });
  const make = (s: Who, title: string, starts: string, more: object = {}) => team.events.create(s, { title, startsAt: at(starts), endsAt: new Date(at(starts).getTime() + 3_600_000), ...more });
  const seen = async (s: Who, day = "2027-04-05") => (await team.events.between(s, at(`${day}T00:00`), at(`${day}T23:59`))).map((e) => e.title).sort();

  it("show what's in them only to their people, in views, search and links", async () => {
    const e = await make(maria, "Rota swap", "2027-04-05T09:00", { teamCalendarId: support, category: "Rota", attendees: [maria.user.id, lena.user.id], body: "Secret detail" });
    await make(maria, "For all", "2027-04-05T09:00");
    expect(await seen(lena)).toEqual(["For all", "Rota swap"]);
    expect(await seen(james)).toEqual(["For all"]);
    expect((await team.events.between(lena, at("2027-04-05T00:00"), at("2027-04-06T00:00"))).find((x) => x.id === e.id)).toMatchObject({ colour: "teal", teamCalendar: "Support" });

    expect((await team.search(lena, "Rota swap")).map((r) => r.title)).toEqual(["Rota swap"]);
    expect(await team.search(james, "Rota swap")).toEqual([]);
    await expect(team.events.get(james, e.id)).rejects.toThrow("doesn't exist");
    await expect(team.events.update(james, e.id, { title: "x", startsAt: e.startsAt, endsAt: e.endsAt })).rejects.toThrow("doesn't exist");
    await expect(team.events.remove(james, e.id)).rejects.toThrow("doesn't exist");
    await expect(team.events.saveTemplate(james, e.id, "x", "UTC")).rejects.toThrow("doesn't exist");
    expect((await team.events.get(lena, e.id)).team).toMatchObject({ name: "Support" });

    // A task everyone sees links to it: only its people see where that goes.
    const t = await team.tasks.create(maria, { title: "Sort it", body: mentionToken({ kind: "event", id: e.id, label: "it" }) });
    expect((await team.tasks.get(lena, t.id)).linked.map((l) => l.title)).toEqual(["Rota swap"]);
    expect((await team.tasks.get(james, t.id)).linked).toEqual([]);

    expect(await team.events.categories(lena)).toEqual(["Rota"]);
    expect(await team.events.categories(james)).toEqual([]);
    expect(await team.teamCalendars.list(james)).toEqual([]);
    expect(await team.teamCalendars.list(other)).toEqual([]);
    // Lena was asked, and hears of it.
    expect((await team.inbox.list(lena)).map((n) => n.about.title)).toContain("Rota swap");
  });

  it("only take people who are in them", async () => {
    await expect(make(maria, "No", "2027-04-06T09:00", { teamCalendarId: support, attendees: [james.user.id] })).rejects.toThrow("James Reyes isn't in the calendar “Support”");
    await expect(make(james, "No", "2027-04-06T09:00", { teamCalendarId: support })).rejects.toThrow("aren't in it");
    await expect(team.teamCalendars.save(james, support, { name: "Mine", colour: "blue", everyone: true, members: [] })).rejects.toThrow("aren't in it");
    await expect(team.teamCalendars.save(lena, null, { name: "Mine", colour: "blue", everyone: true, members: [] })).rejects.toThrow("access");
    await expect(team.teamCalendars.save(maria, null, { name: "Mine", colour: "blue", everyone: false, members: [james.user.id] })).rejects.toThrow("in it yourself");
  });

  it("take every time of a repeating event along, and whoever leaves loses them all", async () => {
    const e = await make(maria, "Stand-up", "2027-04-12T09:00", { repeat: { freq: "daily", every: 1, count: 4 }, attendees: [maria.user.id, james.user.id] });
    await team.events.update(maria, e.id, { title: "Stand-up, long", startsAt: at("2027-04-13T09:00"), endsAt: at("2027-04-13T10:00"), attendees: [maria.user.id, james.user.id] }, { scope: "this", at: at("2027-04-13T09:00") });
    const input = { title: "Stand-up", startsAt: e.startsAt, endsAt: e.endsAt, attendees: [maria.user.id], teamCalendarId: support };
    await expect(team.events.update(maria, e.id, input, { scope: "this", at: e.startsAt })).rejects.toThrow("all of them");
    await expect(team.events.update(james, e.id, input, { scope: "all", at: e.startsAt })).rejects.toThrow("Only the person who made");
    await team.events.update(maria, e.id, input, { scope: "all", at: e.startsAt });
    expect(await seen(james, "2027-04-13")).toEqual([]);
    expect(await seen(james, "2027-04-14")).toEqual([]);
    const [one] = await team.events.between(lena, at("2027-04-13T00:00"), at("2027-04-13T23:00"));
    expect(one).toMatchObject({ title: "Stand-up, long", attendees: [maria.user.id] });

    const save = (members: string[], everyone = false) => team.teamCalendars.save(maria, support, { name: "Support", colour: "teal", everyone, members });
    await save([maria.user.id]);
    expect(await seen(lena)).toEqual(["For all"]);
    const [swap] = (await team.events.between(maria, at("2027-04-05T00:00"), at("2027-04-05T23:00"))).filter((x) => x.title === "Rota swap");
    expect(swap!.attendees).toEqual([maria.user.id]);
    expect((await team.inbox.list(lena)).map((n) => n.about.title)).not.toContain("Rota swap");
    await save([], true);
    expect(await seen(james)).toEqual(["For all", "Rota swap"]);
    expect(await seen(other)).toEqual([]);
    await save([maria.user.id, lena.user.id]);
  });

  it("keep files to their people, whatever becomes of the event", async () => {
    const file = async (name: string) => (await team.files.upload(maria, { name, bytes: new TextEncoder().encode(name), home: "private" })).file.id;
    const sees = async (s: Who, id: string) => team.files.get(s, id).then(() => true, () => false);
    const id = await file("plan.txt");
    const body = mentionToken({ kind: "file", id, label: "plan.txt" });
    const e = await make(maria, "With a file", "2027-04-20T09:00", { teamCalendarId: support, body, uploads: [id] });
    expect([await sees(lena, id), await sees(james, id)]).toEqual([true, false]);
    const change = (more: object) => team.events.update(maria, e.id, { title: "With a file", body, startsAt: e.startsAt, endsAt: e.endsAt, ...more });
    await change({ teamCalendarId: null });
    expect([await sees(lena, id), await sees(james, id)]).toEqual([true, true]);
    await change({ teamCalendarId: support });
    expect([await sees(lena, id), await sees(james, id)]).toEqual([true, false]);
    await change({ isPrivate: true });
    expect([await sees(maria, id), await sees(lena, id)]).toEqual([true, false]);
    await change({ isPrivate: false, teamCalendarId: support });
    expect([await sees(lena, id), await sees(james, id)]).toEqual([true, false]);

    const now = at("2027-04-20T08:00");
    await expect(team.teamCalendars.remove(maria, support, now)).rejects.toThrow("still to come");
    await team.teamCalendars.remove(maria, support, at("2027-05-01T00:00"));
    expect([await sees(maria, id), await sees(lena, id), await sees(james, id)]).toEqual([true, false, false]);
    expect(await seen(james)).toEqual(["For all"]);
    expect(await seen(maria)).toEqual(["For all"]);
    support = await team.teamCalendars.save(maria, null, { name: "Support", colour: "teal", everyone: false, members: [maria.user.id, lena.user.id] });
  });

  it("let only the person who added a file take it out, and refuse a file for people who couldn't open it", async () => {
    const id = (await team.files.upload(maria, { name: "rota.txt", bytes: new TextEncoder().encode("rota"), home: "private" })).file.id;
    const body = mentionToken({ kind: "file", id, label: "rota.txt" });
    const a = await make(maria, "One with it", "2027-04-21T09:00", { teamCalendarId: support, body, uploads: [id] });
    await make(maria, "Another with it", "2027-04-22T09:00", { teamCalendarId: support, body, uploads: [id] });
    const people = (...who: Who[]) => team.teamCalendars.save(maria, support, { name: "Support", colour: "teal", everyone: false, members: who.map((w) => w.user.id) });
    await people(maria, lena, james);
    await expect(team.files.move(james, id, { home: "shared" })).rejects.toThrow("Only the person who added");
    await people(maria, lena);
    const priv = async () => (await team.search(maria, "rota.txt")).find((r) => r.id === id)!.isPrivate;
    expect(await priv()).toBe(true);
    const input = { title: "One with it", body, startsAt: a.startsAt, endsAt: a.endsAt };
    await expect(team.events.update(maria, a.id, { ...input, teamCalendarId: null })).rejects.toThrow("another event in the same calendar");
    await team.teamCalendars.save(maria, support, { name: "Support", colour: "teal", everyone: true, members: [] });
    expect(await priv()).toBe(false);
    await team.teamCalendars.save(maria, support, { name: "Support", colour: "teal", everyone: false, members: [maria.user.id, lena.user.id] });
    await team.files.move(maria, id, { home: "shared" });
    expect((await team.files.get(james, id)).file.id).toBe(id);
  });

  it("keep one time's own category when only its hour changes", async () => {
    const e = await make(maria, "Weekly", "2027-06-07T09:00", { category: "Team", repeat: { freq: "daily", every: 1, count: 3 } });
    const slot = at("2027-06-08T09:00");
    const { id } = await team.events.update(maria, e.id, { title: "Weekly", startsAt: slot, endsAt: at("2027-06-08T10:00"), category: "Special" }, { scope: "this", at: slot });
    await team.events.move(maria, id, { startsAt: at("2027-06-08T11:00"), endsAt: at("2027-06-08T12:00") });
    expect((await team.events.get(maria, id)).event.category).toBe("Special");
    const t = await team.events.saveTemplate(maria, e.id, "That time", "UTC", slot);
    expect((await team.events.templates(maria)).find((x) => x.id === t)!.event).toMatchObject({ time: "11:00", category: "Special" });
    await team.events.removeTemplate(maria, t);
  });

  it("can be left out of someone's own view", async () => {
    await make(maria, "Quiet", "2027-04-25T09:00", { teamCalendarId: support });
    await team.teamCalendars.setShown(lena, support, false);
    expect(await seen(lena, "2027-04-25")).toEqual([]);
    expect(await seen(maria, "2027-04-25")).toEqual(["Quiet"]);
    expect((await team.search(lena, "Quiet")).length).toBe(1);
    await team.teamCalendars.setShown(lena, support, true);
    expect(await seen(lena, "2027-04-25")).toEqual(["Quiet"]);
    await expect(team.teamCalendars.setShown(james, support, false)).rejects.toThrow("aren't in it");
  });

  it("count towards being busy for those who can see them", async () => {
    await make(maria, "Hidden meeting", "2027-04-27T09:00", { teamCalendarId: support, attendees: [maria.user.id] });
    const busy = async (s: Who) => (await team.bookings.teamTimes(s, { people: [maria.user.id], minutes: 30, from: "2027-04-27", days: 1, tz: "UTC" })).people[0]!.busy.length;
    expect(await busy(lena)).toBe(1);
    expect(await busy(james)).toBe(0);
  });

  it("templates belong to one person, and leave out the day", async () => {
    const e = await make(maria, "Retro", "2027-07-05T08:30", { location: "https://meet.example.org/x", category: "Team", teamCalendarId: support, attendees: [maria.user.id, lena.user.id], repeat: { freq: "weekly", every: 2, until: "2027-08-30" } });
    const id = await team.events.saveTemplate(maria, e.id, "Retrospective", "Europe/London");
    const [t] = await team.events.templates(maria);
    expect(t).toMatchObject({ id, name: "Retrospective", event: { title: "Retro", time: "09:30", minutes: 60, category: "Team", teamCalendarId: support, repeat: { freq: "weekly", every: 2 } } });
    expect(t!.event.repeat!.until).toBeUndefined();
    expect(await team.events.templates(lena)).toEqual([]);
    await team.events.removeTemplate(lena, id);
    expect(await team.events.templates(maria)).toHaveLength(1);
    await team.events.removeTemplate(maria, id);
    expect(await team.events.templates(maria)).toEqual([]);
  });

  it("give each of several reminders once", async () => {
    const e = await make(maria, "Big day", "2027-09-01T12:00", { attendees: [maria.user.id, james.user.id], location: "https://meet.example.org/big" });
    await team.events.setReminder(maria, e.id, [10, 1440, 60, 60]);
    expect((await team.events.get(maria, e.id)).reminder).toEqual({ minutes: 10, more: [60, 1440] });
    const given = (x: string) => team.events.remind(at(x));
    expect(await given("2027-08-31T11:59")).toBe(0);
    expect(await given("2027-08-31T12:00")).toBe(1);
    expect(await given("2027-08-31T12:01")).toBe(0);
    expect(await given("2027-09-01T11:00")).toBe(1);
    expect(await given("2027-09-01T11:01")).toBe(0);
    // James has the usual one, at the same time as Maria's last.
    expect(await given("2027-09-01T11:50")).toBe(2);
    expect(await given("2027-09-01T11:51")).toBe(0);
    // One chosen when its moment has passed isn't given late.
    await team.events.setReminder(james, e.id, [10, 30]);
    expect(await given("2027-09-01T11:52")).toBe(0);
    const [n] = (await team.inbox.list(maria)).filter((x) => x.type === "reminder");
    expect(n!.about.join).toBe(`/calendar/${e.id}/join`);

    await expect(team.events.setReminder(maria, e.id, [10, 7])).rejects.toThrow("Choose one");
    await expect(team.events.setReminder(maria, e.id, [0, 5, 10, 15, 30, 60])).rejects.toThrow("at most");
    await team.events.setReminder(maria, e.id, []);
    expect((await team.events.get(maria, e.id)).reminder).toEqual({ minutes: null });
  });

  it("aren't reminded again of what was given before there could be several", async () => {
    const e = await make(maria, "From before", "2027-10-01T12:00", { attendees: [maria.user.id] });
    await h!.pool.query("insert into team_reminders_given (event_id, user_id, starts_at, clear_at) values ($1, $2, $3, $4)", [e.id, maria.user.id, at("2027-10-01T12:00"), at("2027-10-02T12:00")]);
    expect(await team.events.remind(at("2027-10-01T11:55"))).toBe(0);
  });
});
