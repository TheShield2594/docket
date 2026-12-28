import { describe, expect, it } from "vitest";
import { embedToken, findMentions, mentionToken, outsideText, parse, parseInline, plainText, readEmbed, shorten } from "../src/text";

describe("mentions", () => {
  it("round-trips a label with brackets and newlines", () => {
    const token = mentionToken({ label: "Fix [urgent]\nthing", kind: "task", id: "tsk_1" });
    expect(token).toBe("@[Fix urgent thing](task:tsk_1)");
    expect(findMentions(`a ${token} b ${token}`)).toEqual([{ label: "Fix urgent thing", kind: "task", id: "tsk_1" }]);
  });
});

describe("shorten", () => {
  it("never cuts a mention in two", () => {
    const token = mentionToken({ label: "James", kind: "user", id: "usr_1" });
    expect(shorten(`ask ${token} now`, 12)).toBe("ask…");
    expect(shorten(`${"a".repeat(8)}😀 and more`, 10)).toBe(`${"a".repeat(8)}…`);
    expect(plainText(`${"a".repeat(8)}😀 and more`, 10)).toBe(`${"a".repeat(8)}…`);
    expect(shorten(`ask ${token} now, or later`, token.length + 9)).toBe(`ask ${token} now…`);
    expect(shorten("short", 12)).toBe("short");
  });
});

describe("parse", () => {
  it("reads headings, lists with boxes, quotes and code", () => {
    const blocks = parse("# Plan\n\n- [ ] one\n  - [x] two\n- three\n\n1. first\n\n> said\n> twice\n\n```\n<b>\n```\n---\ntext\nmore");
    expect(blocks.map((b) => b.type)).toEqual(["heading", "list", "list", "quote", "code", "rule", "paragraph"]);
    expect(blocks[1]).toMatchObject({ ordered: false, items: [{ checked: false, depth: 0 }, { checked: true, depth: 1 }, { checked: null }] });
  });

  it("only links to web and mail addresses", () => {
    expect(parseInline("[x](javascript:alert(1))").some((i) => i.type === "link")).toBe(false);
    expect(parseInline("see https://a.test/b. Then")).toEqual([
      { type: "text", text: "see " },
      { type: "link", href: "https://a.test/b", text: "https://a.test/b" },
      { type: "text", text: ". Then" },
    ]);
  });

  it("reads bold and leaves arithmetic alone", () => {
    expect(parseInline("2 * 3 * 4")).toEqual([{ type: "text", text: "2 * 3 * 4" }]);
    expect(parseInline("**a**")).toEqual([{ type: "strong", children: [{ type: "text", text: "a" }] }]);
  });

  it("stays quick on hostile input", () => {
    const started = Date.now();
    parse("*".repeat(20_000));
    parse("@[".repeat(10_000));
    parse("[a](".repeat(5_000));
    expect(Date.now() - started).toBeLessThan(2000);
  });
});

it("plainText flattens to one line", () => {
  expect(plainText("# Hi\n- [ ] **do** @[Ada](user:usr_1)")).toBe("Hi do @Ada");
  expect(plainText("x".repeat(500), 10)).toHaveLength(10);
});

describe("databases shown in a note", () => {
  const token = embedToken({ label: "Suppliers", id: "dbs_1", query: "layout=board&f=fld_1.is.opt_1" });
  it("is a line of its own, and still a mention", () => {
    expect(token).toBe("!@[Suppliers](database:dbs_1){layout=board&f=fld_1.is.opt_1}");
    expect(parse(`before\n${token}\nafter`)).toEqual([
      { type: "paragraph", children: [{ type: "text", text: "before" }] },
      { type: "embed", label: "Suppliers", id: "dbs_1", query: "layout=board&f=fld_1.is.opt_1" },
      { type: "paragraph", children: [{ type: "text", text: "after" }] },
    ]);
    expect(findMentions(token)).toEqual([{ label: "Suppliers", kind: "database", id: "dbs_1" }]);
    expect(readEmbed(embedToken({ label: "A", id: "dbs_1", query: "" }))).toEqual({ label: "A", id: "dbs_1", query: "" });
  });
  it("is only its name in plain text", () => {
    expect(plainText(`See\n${token}`)).toBe("See Suppliers");
    expect(outsideText(`See\n${token}\nok`)).toBe("See\nSuppliers\nok");
    expect(readEmbed(`look ${token}`)).toBe(null);
    expect(readEmbed("!@[Ada](user:usr_1)")).toBe(null);
  });
});
