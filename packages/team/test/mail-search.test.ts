import { describe, expect, it } from "vitest";
import { fits, isFrom, NO_RULE, outcomeOf, ruleError, ruleText, type MailRuleParts } from "../src/mail-rules";
import { parseMailSearch, SEARCH_HELP } from "../src/mail-search";

const p = (q: string) => parseMailSearch(q, "2026-03-10");
const none = { from: [], to: [], subject: [], hasAttachment: false, text: "" };

describe("searching mail", () => {
  it("leaves a search without operators as it was typed", () => {
    expect(p("  spring   term ")).toEqual({ ...none, text: "spring   term" });
    expect(p('"spring term"').text).toBe('"spring term"');
    expect(p("")).toEqual(none);
  });

  it("reads each operator, in any case, with quotation marks for more words", () => {
    expect(p('FROM:ada to:"Front Desk" subject:"spring term" has:attachment is:unread lease')).toEqual({ from: ["ada"], to: ["Front Desk"], subject: ["spring term"], hasAttachment: true, unread: true, text: "lease" });
    expect(p("from:ada from:lovelace").from).toEqual(["ada", "lovelace"]);
    expect(p("is:read").unread).toBe(false);
    expect(p('one from:ada "two three" four').text).toBe("one two three four");
  });

  it("takes days as they're usually written, and the narrower of two", () => {
    expect(p("before:2026-03-01 after:2026/2/3")).toEqual({ ...none, before: "2026-03-01", after: "2026-02-03" });
    expect([p("after:today").after, p("before:yesterday").before]).toEqual(["2026-03-10", "2026-03-09"]);
    expect(p("after:2026-01-01 after:2026-02-01 before:2026-04-01 before:2026-03-01")).toMatchObject({ after: "2026-02-01", before: "2026-03-01" });
    expect(parseMailSearch("before:yesterday", "2026-03-01").before).toBe("2026-02-28");
  });

  it("looks for what isn't an operator, or makes no sense as one, as text", () => {
    for (const q of ["re: lunch", "https://example.org/x", "before:2026-02-30", "before:soon", "has:wings", "is:urgent", "from:", "note:this"]) expect(p(q)).toEqual({ ...none, text: q });
    expect(p("from:ada before:soon")).toEqual({ ...none, from: ["ada"], text: "before:soon" });
  });

  it("explains itself with examples that work", () => {
    for (const { example } of SEARCH_HELP) expect(p(example).text, example).toBe("");
  });
});

describe("rules for mail", () => {
  const rule = (r: Partial<MailRuleParts>) => ({ ...NO_RULE, tz: "UTC", ...r });
  const mail = { from: { name: "Ada Lovelace", address: "ada@news.example.org" }, subject: "Your Weekly Digest" };

  it("tells a whole address from part of one", () => {
    expect(["ada@news.example.org", "ADA@news.example.org", "@news.example.org", "@example.org", "lovelace", ""].map((w) => isFrom(mail.from, w))).toEqual([true, true, true, true, true, true]);
    expect(["da@news.example.org", "@ample.org", "ada@example.org", "bob"].map((w) => isFrom(mail.from, w))).toEqual([false, false, false, false]);
  });

  it("needs everything it names, and never fits when it names nothing", () => {
    expect(fits(rule({ from: "ada", subject: "weekly" }), mail, new Set())).toBe(true);
    expect(fits(rule({ from: "ada", subject: "monthly" }), mail, new Set())).toBe(false);
    expect(fits(rule({ labelId: "a" }), mail, new Set(["b"]))).toBe(false);
    expect(fits(rule({}), mail, new Set())).toBe(false);
  });

  it("does what each rule that fits says, in order", () => {
    const out = outcomeOf([rule({ from: "ada", addLabelId: "news" }), rule({ labelId: "news", archive: true, read: true }), rule({ from: "bob", assigneeId: "x" }), rule({ from: "ada", assigneeId: "y" })], mail);
    expect(out).toEqual({ block: false, archive: true, read: true, labels: ["news"], assigneeId: "y", snooze: null });
    expect(outcomeOf([rule({ from: "ada", archive: true }), rule({ from: "ada", snooze: "tomorrow" })].map((r) => ({ ...r, tz: "Asia/Tokyo" })), mail)).toMatchObject({ archive: false, snooze: { choice: "tomorrow", tz: "Asia/Tokyo" } });
  });

  it("does nothing else with mail from someone who's blocked", () => {
    expect(outcomeOf([rule({ from: "ada", addLabelId: "news", assigneeId: "y" }), rule({ from: "ada@news.example.org", block: true }), rule({ from: "ada", archive: true })], mail)).toEqual({ block: true, archive: false, read: true, labels: [], assigneeId: null, snooze: null });
  });

  it("refuses ones that make no sense", () => {
    expect([ruleError(rule({ archive: true })), ruleError(rule({ from: "a" })), ruleError(rule({ subject: "a", block: true })), ruleError(rule({ from: "a", archive: true, snooze: "week" })), ruleError(rule({ from: "a", snooze: "never" }))].map(Boolean)).toEqual([true, true, true, true, true]);
    expect([ruleError(rule({ from: "a", archive: true })), ruleError(rule({ from: "a@b.org", block: true })), ruleError(rule({ labelId: "l", snooze: "week" }))]).toEqual([null, null, null]);
  });

  it("says what it does", () => {
    const say = (r: Partial<MailRuleParts>) => ruleText(rule(r), (id) => id.toUpperCase(), () => "James");
    expect(say({ from: "ada", subject: "digest", archive: true, read: true, addLabelId: "news" })).toBe("Mail from ada and with “digest” in the subject is archived, is marked read and gets the label NEWS");
    expect(say({ labelId: "news", assigneeId: "x" })).toBe("Mail labelled NEWS is given to James");
    expect(say({ from: "a@b.org", block: true })).toBe("Mail from a@b.org goes to the trash");
    expect(say({ from: "a@b.org", subject: "offer", block: true })).toBe("Mail from a@b.org and with “offer” in the subject goes to the trash");
  });
});
