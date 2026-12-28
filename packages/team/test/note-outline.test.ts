import { describe, expect, it } from "vitest";
import { excerptAroundMention, extractOutline, parse, plainText } from "../src/text";

const parseBlocks = (text: string) => parse(text.trim());

describe("note outline", () => {
  it("lists headings with source line numbers and skips fenced code", () => {
    const markdown = ["# Title", "", "## First *heading*", "```md", "# not a heading", "```", "### Third @[Ada](user:usr_1)", "text", "~~~", "## also hidden", "~~~", "#### Last ##"].join("\n");
    expect(extractOutline(markdown)).toEqual([
      { level: 1, text: "Title", line: 1 },
      { level: 2, text: "First heading", line: 3 },
      { level: 3, text: "Third @Ada", line: 7 },
      { level: 4, text: "Last", line: 12 },
    ]);
  });

  it("ignores blank or non-heading lines", () => {
    expect(extractOutline("just text\n\n#\n# Real")).toEqual([{ level: 1, text: "Real", line: 4 }]);
  });

  it("matches the rendered parse for tilde fences and heading levels", () => {
    const markdown = ["# One", "~~~", "## Hidden", "~~~", "##### Deep"].join("\n");
    expect(extractOutline(markdown)).toEqual([
      { level: 1, text: "One", line: 1 },
      { level: 5, text: "Deep", line: 5 },
    ]);
    expect(parse(markdown)).toEqual([
      { type: "heading", level: 1, children: [{ type: "text", text: "One" }] },
      { type: "code", text: "## Hidden" },
      { type: "heading", level: 5, children: [{ type: "text", text: "Deep" }] },
    ]);
  });
});

describe("mention context", () => {
  const mention = "@[Plan](note:nte_1)";
  it("quotes the line around a mention, without the raw token", () => {
    const markdown = `Before this line talks about ${mention} and then continues with more words after it.\nSecond line.`;
    const excerpt = excerptAroundMention(markdown, "note", "nte_1");
    expect(excerpt).toContain("Before this line");
    expect(excerpt).toContain("Plan");
    expect(excerpt).toContain("continues");
    expect(excerpt).not.toContain("](");
  });

  it("shortens long context with ellipses and finds the exact kind and id", () => {
    const markdown = `${"word ".repeat(30)}${mention}${" more".repeat(30)}`;
    const excerpt = excerptAroundMention(markdown, "note", "nte_1", 12);
    expect(excerpt.startsWith("…")).toBe(true);
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt).toContain("Plan");
    expect(excerptAroundMention(markdown, "task", "nte_1")).toBe("");
    expect(excerptAroundMention(markdown, "note", "nte_2")).toBe("");
    expect(excerptAroundMention("no mentions here", "note", "nte_1")).toBe("");
  });

  it("keeps excerpt boundaries outside mentioning tokens", () => {
    const long = "a long mention label with several words".repeat(3);
    const before = `@[${long}](note:nte_other)`;
    const excerpt = excerptAroundMention(`${before} before ${mention}`, "note", "nte_1", 35);
    expect(excerpt).not.toContain("](note:nte_other)");
    expect(excerpt).toContain("Plan");
    const after = `@[${long}](note:nte_other2)`;
    const excerpt2 = excerptAroundMention(`${mention} after ${after}`, "note", "nte_1", 35);
    expect(excerpt2).not.toContain("](note:nte_other2)");
    expect(excerpt2).toContain("Plan");
  });
});

describe("callouts", () => {
  it("parses note, tip and warning callouts and leaves ordinary quotes alone", () => {
    const blocks = parseBlocks(`
> [!note]
> Remember this

> [!TIP] Quick thought

> [!Warning]
> Be careful
> Still careful

> ordinary quote
`);
    expect(blocks).toEqual([
      { type: "callout", tone: "note", children: [{ type: "text", text: "Remember this" }] },
      { type: "callout", tone: "tip", children: [{ type: "text", text: "Quick thought" }] },
      { type: "callout", tone: "warning", children: [{ type: "text", text: "Be careful\nStill careful" }] },
      { type: "quote", children: [{ type: "text", text: "ordinary quote" }] },
    ]);
  });

  it("keeps plain text readable without marker tokens", () => {
    expect(plainText("> [!note]\n> Remember **this**")).toBe("Remember this");
    expect(plainText("> [!warning] Careful now")).toBe("Careful now");
    expect(plainText("[!note] literal notation")).toBe("[!note] literal notation");
    expect(plainText("> quote\n> [!tip] literal")).toBe("quote [!tip] literal");
  });
});

