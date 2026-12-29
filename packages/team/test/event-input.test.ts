import { describe, expect, it } from "vitest";
import { meetingLink } from "../src/calendar";
import { parseQuickEvent } from "../src/event-input";
import { localInput } from "../src/time";

const people = [
  { id: "sam", name: "Sam Okafor" },
  { id: "lena", name: "Lena Fischer" },
  { id: "jo1", name: "Jo Park" },
  { id: "jo2", name: "Jo Lind" },
];
// A Wednesday, at a quarter past ten in London.
const NOW = new Date("2027-01-13T10:15:00Z");
const read = (text: string, tz = "Europe/London", now = NOW) => {
  const e = parseQuickEvent(text, { now, tz, people })!;
  const show = (d: Date) => localInput(d, e.allDay ? "UTC" : tz);
  return { ...e, from: show(e.startsAt), to: show(e.endsAt) };
};
/** The title, and when it is by the clock. */
const brief = (text: string, tz?: string, now?: Date) => {
  const { title, from, to } = read(text, tz, now);
  return `${title} | ${from} ${to.slice(0, 10) === from.slice(0, 10) ? to.slice(11) : to}`;
};

describe("an event from a line", () => {
  it("has a title, a day, a time and who it's with", () => {
    const e = read("lunch with Sam tomorrow 1pm");
    expect(e).toMatchObject({ title: "Lunch with Sam", from: "2027-01-14T13:00", to: "2027-01-14T14:00", allDay: false, people: ["sam"], guests: [], repeat: null, assumed: { day: false, time: false, length: true } });
    expect(parseQuickEvent("   ", { now: NOW, tz: "UTC" })).toBeNull();
  });

  it.each([
    ["Dentist 5 March 14:30", "Dentist | 2027-03-05T14:30 15:30"],
    ["Dentist on March 5th at 2.30pm", "Dentist | 2027-03-05T14:30 15:30"],
    ["Offsite 3 Jan 2028 9am", "Offsite | 2028-01-03T09:00 10:00"],
    ["Review 2027-02-01 at 9", "Review | 2027-02-01T09:00 10:00"],
    ["Review Friday 11am", "Review | 2027-01-15T11:00 12:00"],
    ["Review next Wednesday 11am", "Review | 2027-01-20T11:00 12:00"],
    ["Review in 3 days at noon", "Review | 2027-01-16T12:00 13:00"],
    ["Review in two weeks at 9:15", "Review | 2027-01-27T09:15 10:15"],
    ["Pay run on the 5th at 10am", "Pay run | 2027-02-05T10:00 11:00"],
    ["Pay run on the 31st at 10am", "Pay run | 2027-01-31T10:00 11:00"],
    ["Drinks tonight at 8", "Drinks | 2027-01-13T20:00 21:00"],
    ["Drinks tomorrow evening", "Drinks | 2027-01-14T19:00 20:00"],
  ])("reads the day in %s", (text, is) => expect(brief(text)).toBe(is));

  it.each([
    ["Call at 3", "Call | 2027-01-13T15:00 16:00"],
    ["Call at 8 tomorrow", "Call | 2027-01-14T08:00 09:00"],
    ["Call 1-2pm", "Call | 2027-01-13T13:00 14:00"],
    ["Call 11 to 1pm", "Call | 2027-01-13T11:00 13:00"],
    ["Call 12-1pm", "Call | 2027-01-13T12:00 13:00"],
    ["Workshop tomorrow from 9 to 5", "Workshop | 2027-01-14T09:00 17:00"],
    ["Workshop 13:00-14:45", "Workshop | 2027-01-13T13:00 14:45"],
    ["Workshop 2pm until 4", "Workshop | 2027-01-13T14:00 16:00"],
    ["Workshop between 10:30 and 11:15 tomorrow", "Workshop | 2027-01-14T10:30 11:15"],
    ["Night shift 10pm to 6am", "Night shift | 2027-01-13T22:00 2027-01-14T06:00"],
    ["Night shift 10 to 6am", "Night shift | 2027-01-13T22:00 2027-01-14T06:00"],
    ["Party 11pm to 12", "Party | 2027-01-13T23:00 2027-01-14T00:00"],
    ["Call 11am to 12", "Call | 2027-01-13T11:00 12:00"],
    // Over for today, so it's the next one.
    ["Call 9am", "Call | 2027-01-14T09:00 10:00"],
    ["Call Wednesday 9am", "Call | 2027-01-20T09:00 10:00"],
    ["Call today 9am", "Call | 2027-01-13T09:00 10:00"],
    // Nothing said about when.
    ["Think", "Think | 2027-01-13T11:00 12:00"],
  ])("reads the time in %s", (text, is) => expect(brief(text)).toBe(is));

  it.each([
    ["Chat 2pm for 30 minutes", "Chat | 2027-01-13T14:00 14:30"],
    ["Chat 2pm for half an hour", "Chat | 2027-01-13T14:00 14:30"],
    ["45 min chat at 2", "Chat | 2027-01-13T14:00 14:45"],
    ["Chat for 1.5 hours at 2pm", "Chat | 2027-01-13T14:00 15:30"],
    ["Chat 2pm 1h30", "Chat | 2027-01-13T14:00 15:30"],
    ["Chat 2pm for an hour and a half", "Chat | 2027-01-13T14:00 15:30"],
    ["Chat 2pm for 2 hours", "Chat | 2027-01-13T14:00 16:00"],
    ["Chat in 20 minutes for 10 mins", "Chat | 2027-01-13T10:35 10:45"],
  ])("reads how long it is in %s", (text, is) => {
    expect(brief(text)).toBe(is);
    expect(read(text).assumed.length).toBe(false);
  });

  it("lasts all day when no time is given", () => {
    expect(read("Conference 5 March")).toMatchObject({ title: "Conference", allDay: true, from: "2027-03-05T00:00", to: "2027-03-06T00:00", assumed: { time: true } });
    expect(read("Conference 5-7 March")).toMatchObject({ allDay: true, from: "2027-03-05T00:00", to: "2027-03-08T00:00" });
    expect(read("Holiday Monday for 3 days")).toMatchObject({ title: "Holiday", allDay: true, from: "2027-01-18T00:00", to: "2027-01-21T00:00" });
    expect(read("all day hackathon tomorrow")).toMatchObject({ title: "Hackathon", allDay: true, from: "2027-01-14T00:00", assumed: { time: false } });
  });

  it("knows people by name, and others by their address", () => {
    expect(read("Lunch with Lena Fischer and sam at 1").people).toEqual(["lena", "sam"]);
    expect(read("Lunch with Jo at 1")).toMatchObject({ people: [], unsure: ["Jo"] });
    expect(read("Lunch with Jo Park at 1")).toMatchObject({ people: ["jo1"], unsure: [] });
    // Not someone who's only talked about.
    expect(read("Review with Lena about Sam at 1").people).toEqual(["lena"]);
    expect(read("Sam's birthday tomorrow").people).toEqual([]);
    expect(read("Planning @lena tomorrow 9am")).toMatchObject({ title: "Planning lena", people: ["lena"] });
    expect(read("Pitch with Ada@Example.org tomorrow 2pm")).toMatchObject({ title: "Pitch", guests: ["ada@example.org"] });
    expect(read("Pitch with ada@example.org and Sam, bo@example.org 2pm")).toMatchObject({ title: "Pitch with Sam", guests: ["ada@example.org", "bo@example.org"], people: ["sam"] });
  });

  it.each([
    ["Stand-up every weekday 9:30", "Stand-up | 2027-01-14T09:30 10:30", { freq: "weekly", every: 1, days: [0, 1, 2, 3, 4] }],
    ["Stand-up every day at 11", "Stand-up | 2027-01-13T11:00 12:00", { freq: "daily", every: 1 }],
    ["1:1 with Sam every Monday 2pm", "1:1 with Sam | 2027-01-18T14:00 15:00", { freq: "weekly", every: 1 }],
    ["Gym every Tuesday and Thursday 7am", "Gym | 2027-01-14T07:00 08:00", { freq: "weekly", every: 1, days: [1, 3] }],
    ["Retro every 2 weeks on Friday 3pm", "Retro | 2027-01-15T15:00 16:00", { freq: "weekly", every: 2 }],
    ["Retro every other Friday 3pm", "Retro | 2027-01-15T15:00 16:00", { freq: "weekly", every: 2 }],
    ["Retro fortnightly 3pm", "Retro | 2027-01-13T15:00 16:00", { freq: "weekly", every: 2 }],
    ["Weekly review Friday 4pm", "Weekly review | 2027-01-15T16:00 17:00", { freq: "weekly", every: 1 }],
    ["Rent every month on the 1st at 9am", "Rent | 2027-02-01T09:00 10:00", { freq: "monthly", every: 1 }],
    ["Course every Monday 6pm until 1 March", "Course | 2027-01-18T18:00 19:00", { freq: "weekly", every: 1, until: "2027-03-01" }],
    ["Course every Monday 6pm for 6 weeks", "Course | 2027-01-18T18:00 19:00", { freq: "weekly", every: 1, until: "2027-02-28" }],
    ["Course every Monday 6pm 10 times", "Course | 2027-01-18T18:00 19:00", { freq: "weekly", every: 1, count: 10 }],
  ])("reads how often it is in %s", (text, is, repeat) => {
    expect(brief(text)).toBe(is);
    expect(read(text).repeat).toEqual(repeat);
  });

  it("leaves in the title what isn't a time", () => {
    for (const text of ["Budget 2027", "Top 10 ideas", "Release 2.10", "Room 4 inspection", "Meet 3-4 candidates", "Spend £1.50"]) expect(brief(text)).toBe(`${text} | 2027-01-13T11:00 12:00`);
    expect(brief("Call at 25:00")).toContain("Call at 25:00");
    expect(read("Demo tomorrow 3pm https://meet.example.org/a-10-30")).toMatchObject({ title: "Demo", from: "2027-01-14T15:00", location: "https://meet.example.org/a-10-30" });
  });

  it("goes by the clock where the person is", () => {
    // Already Thursday in Sydney and Kolkata's afternoon.
    expect(brief("Call tomorrow 9am", "Australia/Sydney", new Date("2027-01-13T14:00:00Z"))).toBe("Call | 2027-01-15T09:00 10:00");
    expect(read("Call tomorrow 9am", "Asia/Kolkata").startsAt.toISOString()).toBe("2027-01-14T03:30:00.000Z");
    expect(read("Call tomorrow 9am", "America/New_York").startsAt.toISOString()).toBe("2027-01-14T14:00:00.000Z");
    // A quarter past five in the morning there, so nine is still to come.
    expect(brief("Call 9am", "America/New_York")).toBe("Call | 2027-01-13T09:00 10:00");
  });

  it("allows for the clocks changing", () => {
    // Clocks go forward in London on 28 March, at 01:00.
    const spring = new Date("2027-03-27T12:00:00Z");
    expect(read("Run tomorrow 9am", "Europe/London", spring).startsAt.toISOString()).toBe("2027-03-28T08:00:00.000Z");
    const skipped = read("Backup tomorrow 1:30am to 2:30am", "Europe/London", spring);
    expect([skipped.from, skipped.to]).toEqual(["2027-03-28T02:30", "2027-03-28T03:30"]);
    const night = read("Night shift tonight 10pm to 6am", "Europe/London", spring);
    expect([night.to, night.endsAt.getTime() - night.startsAt.getTime()]).toEqual(["2027-03-28T06:00", 7 * 3_600_000]);
    // Eight hours is eight hours, whatever the clock says then.
    expect(read("Night shift tonight 10pm for 8 hours", "Europe/London", spring).to).toBe("2027-03-28T07:00");
    // And back in New York on 7 November.
    const autumn = new Date("2027-11-06T16:00:00Z");
    const long = read("Migration tomorrow 12am to 4am", "America/New_York", autumn);
    expect(long.endsAt.getTime() - long.startsAt.getTime()).toBe(5 * 3_600_000);
    expect(read("Brunch tomorrow 11am", "America/New_York", autumn).startsAt.toISOString()).toBe("2027-11-07T16:00:00.000Z");
    expect(read("Walk tomorrow", "America/New_York", autumn)).toMatchObject({ allDay: true, from: "2027-11-07T00:00", to: "2027-11-08T00:00" });
  });
});

describe("a line that isn't finished", () => {
  it("never repeats on a day there isn't, whatever's typed", () => {
    for (const text of ["Gym every wednesday", "Gym every mon, thurs and sun 7am", "Gym weekly on thur", "Gym every week on tues"])
      for (let i = 1; i <= text.length; i++) {
        const e = parseQuickEvent(text.slice(0, i), { now: NOW, tz: "Europe/London", people });
        for (const d of e?.repeat?.days ?? []) expect([0, 1, 2, 3, 4, 5, 6]).toContain(d);
      }
  });
  it("takes no notice of none of something", () => {
    expect(brief("Chat 2pm for 0 minutes")).toMatch(/2027-01-13T14:00 15:00$/);
    expect(brief("Chat 2pm for 0 hours")).toMatch(/2027-01-13T14:00 15:00$/);
    expect(read("Gym daily 7pm 0 times").repeat).not.toHaveProperty("count", 0);
  });
});

describe("where an event is held online", () => {
  it("is the link given as its place, or one in its details that's for joining", () => {
    expect(meetingLink({ location: "Join: https://calls.example.org/x.", body: "" })).toBe("https://calls.example.org/x");
    expect(meetingLink({ location: "Room 2", body: "Agenda: https://example.org/doc and https://us02web.zoom.us/j/1?pwd=a" })).toBe("https://us02web.zoom.us/j/1?pwd=a");
    expect(meetingLink({ location: "Room 2", body: "https://example.org/doc https://notzoom.us.example.org" })).toBeNull();
    expect(meetingLink({ location: "http://calls.example.org javascript:alert(1)", body: "" })).toBeNull();
  });
});
