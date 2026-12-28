import { describe, expect, it } from "vitest";
import { parseQuickTask } from "../src/tasks";

const today = "2026-12-28"; // Monday
const projects = [
  { id: "prj_home", name: "Home Renovation" },
  { id: "prj_work", name: "Work" },
];

describe("quick task parsing", () => {
  it("reads relative dates", () => {
    expect(parseQuickTask("Call Sam today", { today })).toMatchObject({ title: "Call Sam", dueOn: "2026-12-28", matchedTokens: ["today"] });
    expect(parseQuickTask("Call Sam tomorrow", { today })).toMatchObject({ title: "Call Sam", dueOn: "2026-12-29" });
    expect(parseQuickTask("Notes from yesterday", { today })).toMatchObject({ title: "Notes from", dueOn: "2026-12-27" });
    expect(parseQuickTask("Plan offsite in 3 days", { today })).toMatchObject({ title: "Plan offsite", dueOn: "2026-12-31" });
  });

  it("reads weekday names and next <weekday>", () => {
    expect(parseQuickTask("Standup mon", { today })).toMatchObject({ title: "Standup", dueOn: "2026-12-28" });
    expect(parseQuickTask("Standup next mon", { today })).toMatchObject({ title: "Standup", dueOn: "2027-01-04" });
    expect(parseQuickTask("Ship next tue", { today })).toMatchObject({ title: "Ship", dueOn: "2026-12-29" });
    expect(parseQuickTask("Review Friday", { today })).toMatchObject({ title: "Review", dueOn: "2027-01-01" });
    expect(parseQuickTask("Meet Sam weds", { today })).toMatchObject({ title: "Meet Sam", dueOn: "2026-12-30" });
    expect(parseQuickTask("Meet Sam next weds", { today })).toMatchObject({ title: "Meet Sam", dueOn: "2026-12-30" });
  });

  it("reads ISO and month-name dates, and leaves impossible dates alone", () => {
    expect(parseQuickTask("File taxes 2027-04-15", { today })).toMatchObject({ title: "File taxes", dueOn: "2027-04-15" });
    expect(parseQuickTask("Birthday Jan 15", { today })).toMatchObject({ title: "Birthday", dueOn: "2027-01-15" });
    expect(parseQuickTask("Party 15 Jan", { today })).toMatchObject({ title: "Party", dueOn: "2027-01-15" });
    expect(parseQuickTask("Year end Dec 30", { today })).toMatchObject({ title: "Year end", dueOn: "2026-12-30" });
    expect(parseQuickTask("Leap birthday Feb 29", { today })).toMatchObject({ title: "Leap birthday", dueOn: "2028-02-29" });
    expect(parseQuickTask("Bad date 2026-02-30", { today })).toEqual({ title: "Bad date 2026-02-30", matchedTokens: [] });
    expect(parseQuickTask("Bad day Feb 30", { today })).toEqual({ title: "Bad day Feb 30", matchedTokens: [] });
  });

  it("maps priority tokens like Todoist", () => {
    for (const token of ["!1", "p1", "P1"]) expect(parseQuickTask(`Do it ${token}`, { today })).toMatchObject({ title: "Do it", priority: 3 });
    expect(parseQuickTask("Do it !2", { today })).toMatchObject({ title: "Do it", priority: 2 });
    expect(parseQuickTask("Do it p2", { today })).toMatchObject({ title: "Do it", priority: 2 });
    expect(parseQuickTask("Do it !!", { today })).toMatchObject({ title: "Do it", priority: 2 });
    expect(parseQuickTask("Do it !3", { today })).toMatchObject({ title: "Do it", priority: 1 });
    expect(parseQuickTask("Check p10 later", { today })).toMatchObject({ title: "Check p10 later" });
    expect(parseQuickTask("Review p1.pdf", { today })).toEqual({ title: "Review p1.pdf", matchedTokens: [] });
    expect(parseQuickTask("Review file.p1", { today })).toEqual({ title: "Review file.p1", matchedTokens: [] });
  });

  it("matches projects case-insensitively and ignores unmatched hints", () => {
    expect(parseQuickTask("Paint #work", { today, projects })).toMatchObject({ title: "Paint", projectId: "prj_work", projectHint: "work" });
    expect(parseQuickTask("Fix sink #home-renovation", { today, projects })).toMatchObject({ title: "Fix sink", projectId: "prj_home" });
    expect(parseQuickTask('Fix sink #"Home Renovation"', { today, projects })).toMatchObject({ title: "Fix sink", projectId: "prj_home", projectHint: "Home Renovation" });
    expect(parseQuickTask("Call #nobody", { today, projects })).toEqual({ title: "Call #nobody", projectHint: "nobody", matchedTokens: [] });
    expect(parseQuickTask("Review https://example.org/#Work", { today, projects })).toEqual({ title: "Review https://example.org/#Work", matchedTokens: [] });
    expect(parseQuickTask("sam#work@example.org", { today, projects })).toEqual({ title: "sam#work@example.org", matchedTokens: [] });
    expect(parseQuickTask("Email #work now", { today, projects })).toMatchObject({ title: "Email now", projectId: "prj_work" });
  });

  it("reads repeat phrases and canonical intervals", () => {
    expect(parseQuickTask("Water plants every day", { today })).toMatchObject({ title: "Water plants", repeatRule: "daily" });
    expect(parseQuickTask("Standup every weekday", { today })).toMatchObject({ title: "Standup", repeatRule: "weekdays" });
    expect(parseQuickTask("Report every 2 weeks", { today })).toMatchObject({ title: "Report", repeatRule: "weekly:2" });
    expect(parseQuickTask("Pay rent every month", { today })).toMatchObject({ title: "Pay rent", repeatRule: "monthly" });
    expect(parseQuickTask("Renew domain every year", { today })).toMatchObject({ title: "Renew domain", repeatRule: "yearly" });
  });

  it("combines several tokens at once and keeps title words", () => {
    const parsed = parseQuickTask("Prepare deck next fri !1 #Work every week", { today, projects });
    expect(parsed).toEqual({
      title: "Prepare deck",
      dueOn: "2027-01-01",
      priority: 3,
      projectId: "prj_work",
      projectHint: "Work",
      repeatRule: "weekly",
      matchedTokens: ["next fri", "!1", "#Work", "every week"],
    });
  });

  it("never returns an empty title, and handles empty input", () => {
    expect(parseQuickTask("", { today })).toEqual({ title: "", matchedTokens: [] });
    expect(parseQuickTask("   ", { today })).toEqual({ title: "", matchedTokens: [] });
    expect(parseQuickTask("tomorrow", { today })).toEqual({ title: "tomorrow", dueOn: "2026-12-29", matchedTokens: ["tomorrow"] });
    expect(parseQuickTask("tomorrow !1", { today })).toEqual({ title: "tomorrow !1", dueOn: "2026-12-29", priority: 3, matchedTokens: ["tomorrow", "!1"] });
  });
});
