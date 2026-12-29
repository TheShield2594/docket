import { describe, expect, it } from "vitest";
import {
  buildPaletteGroups,
  CREATE,
  flattenGroups,
  GO_TO,
  groupLabelFor,
  groupResults,
  rankResults,
  searchUrl,
  type EntityHit,
} from "../lib/command-palette";

const hits: EntityHit[] = [
  { kind: "note", id: "n1", title: "Planning notes", href: "/notes/n1", detail: "Private" },
  { kind: "task", id: "t1", title: "Plan launch", href: "/tasks/t1", detail: "T-1 · To do" },
  { kind: "task", id: "t2", title: "Review plan", href: "/tasks/t2", detail: "T-2 · Done", done: true },
  { kind: "thread", id: "th1", title: "Plan with Ada", href: "/mail/th1", detail: "Ada" },
  { kind: "contact", id: "c1", title: "Ada Lovelace", href: "/contacts/c1", detail: "Analytical Engines" },
  { kind: "message", id: "m1", title: "Lunch", href: "/chat/m1", detail: "Plan the week" },
  { kind: "response", id: "r1", title: "Ada · Intake", href: "/docket/responses/r1", detail: "Response ABCD-1234" },
];

describe("command palette catalog", () => {
  it("doesn't offer the trash to people who can only read", () => {
    expect(flattenGroups(buildPaletteGroups("trash", [], false)).map((i) => i.href)).not.toContain("/trash");
    expect(flattenGroups(buildPaletteGroups("trash", [], true)).map((i) => i.href)).toContain("/trash");
  });
  it("offers every app and quick-create action", () => {
    expect(GO_TO.map((c) => c.href)).toEqual(["/today", "/inbox", "/mail", "/calendar", "/tasks", "/notes", "/canvas", "/chat", "/contacts", "/contacts/companies", "/trash", "/docket/responses", "/settings", "/settings/look", "/settings/menu", "/settings/export", "/settings/people"]);
    expect(GO_TO.find((c) => c.href === "/calendar")?.key).toBe("l");
    expect(CREATE.map((c) => c.href)).toEqual(["/tasks/new", "/notes?new=1", "/canvas?new=1", "/mail/new", "/calendar/new", "/contacts?new=1"]);
  });

  it("builds an encoded search URL", () => {
    expect(searchUrl("  plan & review  ")).toBe("/api/search?q=plan%20%26%20review");
  });

  it("gives readable plural headings for each entity kind", () => {
    expect(groupLabelFor("task")).toBe("Tasks");
    expect(groupLabelFor("thread")).toBe("Mail");
    expect(groupLabelFor("company")).toBe("Companies");
    expect(groupLabelFor("response")).toBe("Form responses");
    expect(groupLabelFor("widget")).toBe("Widgets");
  });
});

describe("command palette ranking and grouping", () => {
  it("prefers display-text matches and keeps server-confirmed results at a lower rank", () => {
    expect(rankResults("", hits)).toEqual([]);
    const ranked = rankResults("plan", hits);
    expect(ranked.slice(0, 5).map((h) => h.id)).toEqual(["t1", "n1", "th1", "t2", "m1"]);
    expect(ranked.slice(5).map((h) => h.id)).toEqual(["c1", "r1"]);
    expect(rankResults("ada", hits).slice(0, 3).map((h) => h.id)).toEqual(["c1", "r1", "th1"]);
    expect(rankResults("launch", hits)[0]!.id).toBe("t1");
    expect(rankResults("zzz", hits).map((h) => h.id)).toEqual(["t1", "t2", "n1", "th1", "m1", "c1", "r1"]);

    const bodyMatch: EntityHit = { kind: "note", id: "n2", title: "Release checklist", href: "/notes/n2" };
    expect(rankResults("rotation", [bodyMatch]).map((h) => h.id)).toEqual(["n2"]);
  });

  it("groups results by kind in a stable order and preserves row detail", () => {
    const groups = groupResults("plan", hits);
    expect(groups.map((g) => g.label)).toEqual(["Tasks", "Notes", "Mail", "Messages", "Contacts", "Form responses"]);
    expect(flattenGroups(groups).map((i) => i.key)).toEqual([
      "task:t1",
      "task:t2",
      "note:n1",
      "thread:th1",
      "message:m1",
      "contact:c1",
      "response:r1",
    ]);
    expect(flattenGroups(groups)[1]).toMatchObject({ kind: "task", title: "Review plan", done: true, detail: "T-2 · Done" });
  });

  it("shows Create and Go to commands when the query is empty", () => {
    const groups = buildPaletteGroups("", []);
    expect(groups.map((g) => g.label)).toEqual(["Create", "Go to"]);
    expect(groups[0]!.items.map((i) => i.title)).toEqual(CREATE.map((c) => c.label));
    expect(groups[1]!.items.map((i) => i.title)).toEqual(GO_TO.map((c) => c.label));
    expect(groups[1]!.items.find((i) => i.title === "Calendar")?.shortcut).toBe("g l");
  });

  it("puts grouped search results before matching commands and appends a query-specific task", () => {
    const groups = buildPaletteGroups("launch", hits);
    expect(groups[0]!.items[0]).toMatchObject({ key: "task:t1", title: "Plan launch" });
    const create = groups.find((g) => g.label === "Create")!;
    expect(create.items[0]).toMatchObject({ key: "create-task-query", title: "New task “launch”", href: "/tasks/new?title=launch" });
  });

  it("filters commands by label, keywords and href while preserving create-task title", () => {
    const calendar = buildPaletteGroups("calendar", []);
    expect(calendar.find((g) => g.label === "Go to")!.items.map((i) => i.title)).toEqual(["Calendar"]);
    expect(calendar.find((g) => g.label === "Create")!.items.map((i) => i.title)).toEqual(["New event", "New task “calendar”"]);

    const contacts = buildPaletteGroups("new contact", []);
    expect(contacts.find((g) => g.label === "Create")!.items).toEqual([
      expect.objectContaining({ key: "create-contact", title: "New contact" }),
      expect.objectContaining({ key: "create-task-query", title: "New task “new contact”" }),
    ]);
  });

  it("keeps query text in a matching new-task command", () => {
    const groups = buildPaletteGroups("call the bank", []);
    expect(flattenGroups(groups)).toContainEqual(
      expect.objectContaining({ key: "create-task-query", href: "/tasks/new?title=call%20the%20bank" }),
    );
  });
});

describe("saved prompts", () => {
  const prompts = [{ id: "p 1", name: "Weekly summary", shared: true }, ...Array.from({ length: 8 }, (_, i) => ({ id: `q${i}`, name: `Other ${i}`, shared: false }))];
  it("come last until something's typed, and only a few", () => {
    const groups = buildPaletteGroups("", [], true, prompts);
    expect(groups.at(-1)).toMatchObject({ label: "Prompts" });
    expect(groups.at(-1)!.items).toHaveLength(5);
    expect(groups.at(-1)!.items[0]).toMatchObject({ title: "Weekly summary", href: "/assistant?prompt=p%201", detail: "for everyone" });
  });
  it("come first when they match, and not at all otherwise", () => {
    expect(buildPaletteGroups("week sum", [], true, prompts)[0]).toMatchObject({ label: "Prompts", items: [{ key: "prompt:p 1" }] });
    expect(buildPaletteGroups("zebra", [], true, prompts).some((g) => g.label === "Prompts")).toBe(false);
    expect(buildPaletteGroups("", []).some((g) => g.label === "Prompts")).toBe(false);
  });
});
