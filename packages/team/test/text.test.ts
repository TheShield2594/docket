import { describe, expect, it } from "vitest";
import { findMentions, mentionToken, parse, parseInline, plainText } from "../src/text";

describe("mentions", () => {
  it("round-trips a label with brackets and newlines", () => {
    const token = mentionToken({ label: "Fix [urgent]\nthing", kind: "task", id: "tsk_1" });
    expect(token).toBe("@[Fix urgent thing](task:tsk_1)");
    expect(findMentions(`a ${token} b ${token}`)).toEqual([{ label: "Fix urgent thing", kind: "task", id: "tsk_1" }]);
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
