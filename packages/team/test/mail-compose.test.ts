import { describe, expect, it } from "vitest";
import {
  appendSignature,
  applyFormat,
  formatSignature,
  hasFormatting,
  hasSignature,
  insertSnippet,
  markdownToHtml,
  markdownToText,
  removeSignature,
  renderMailBody,
  snippetSubject,
  toggleSignature,
} from "../src/mail-compose";

describe("compose formatting toolbar", () => {
  it("wraps and unwraps bold and italic around the selection", () => {
    const bold = applyFormat("bold", "Hello world", 0, 5);
    expect(bold).toEqual({ text: "**Hello** world", selectionStart: 2, selectionEnd: 7 });
    expect(applyFormat("bold", bold.text, bold.selectionStart, bold.selectionEnd)).toEqual({ text: "Hello world", selectionStart: 0, selectionEnd: 5 });

    const italic = applyFormat("italic", "Hello world", 6, 11);
    expect(italic).toEqual({ text: "Hello *world*", selectionStart: 7, selectionEnd: 12 });
    expect(applyFormat("italic", italic.text, italic.selectionStart, italic.selectionEnd).text).toBe("Hello world");
  });

  it("inserts a placeholder when nothing is selected", () => {
    const edit = applyFormat("bold", "Hi ", 3, 3);
    expect(edit).toEqual({ text: "Hi **bold text**", selectionStart: 5, selectionEnd: 14 });
  });

  it("makes a Markdown link from the selection or placeholder", () => {
    expect(applyFormat("link", "See docs", 4, 8, "https://example.test/a b")).toEqual({
      text: "See [docs](https://example.test/a%20b)",
      selectionStart: 5,
      selectionEnd: 9,
    });
    expect(applyFormat("link", "", 0, 0, "mailto:hi@example.test").text).toBe("[link text](mailto:hi@example.test)");
    const linked = "[docs](https://example.test)";
    expect(applyFormat("link", linked, 0, linked.length, "").text).toBe("docs");
  });

  it("bullets and quotes every selected line, and toggles them back", () => {
    const bullets = applyFormat("bullet", "one\ntwo", 0, 7);
    expect(bullets.text).toBe("- one\n- two");
    expect(applyFormat("bullet", bullets.text, bullets.selectionStart, bullets.selectionEnd).text).toBe("one\ntwo");

    const quote = applyFormat("quote", "first\n\nsecond", 0, 13);
    expect(quote.text).toBe("> first\n\n> second");
    expect(applyFormat("quote", quote.text, quote.selectionStart, quote.selectionEnd).text).toBe("first\n\nsecond");

    expect(applyFormat("bullet", "", 0, 0)).toEqual({ text: "- ", selectionStart: 2, selectionEnd: 2 });
    expect(applyFormat("quote", "", 0, 0)).toEqual({ text: "> ", selectionStart: 2, selectionEnd: 2 });
  });
});

describe("signatures and snippets", () => {
  it("formats, appends, detects and removes a signature once", () => {
    expect(formatSignature("  \r\nAda\r\nDesk  \r\n\r\n")).toBe("Ada\nDesk");
    expect(appendSignature("Hello", "Ada\nDesk")).toBe("Hello\n\nAda\nDesk");
    expect(appendSignature("Hello\n\nAda\nDesk", "Ada\nDesk")).toBe("Hello\n\nAda\nDesk");
    expect(hasSignature("Hello\n\nAda\nDesk", "Ada\nDesk")).toBe(true);
    expect(removeSignature("Hello\n\nAda\nDesk", "Ada\nDesk")).toBe("Hello");
    expect(removeSignature("Ada\nDesk", "Ada\nDesk")).toBe("");
    expect(toggleSignature("Hello", "Ada\nDesk", true)).toBe("Hello\n\nAda\nDesk");
    expect(toggleSignature("Hello\n\nAda\nDesk", "Ada\nDesk", false)).toBe("Hello");
    expect(appendSignature("Hello", "   ")).toBe("Hello");
  });

  it("inserts a snippet at the selection or end, with spacing", () => {
    expect(insertSnippet("Hi ", "Thanks,\nAda", { start: 3, end: 3 })).toEqual({
      text: "Hi \n\nThanks,\nAda",
      selectionStart: 5,
      selectionEnd: 16,
    });
    expect(insertSnippet("Start\n\nEnd", "Middle", { start: 5, end: 5 }).text).toBe("Start\n\nMiddle\n\nEnd");
    expect(insertSnippet("Hi", "").text).toBe("Hi");
    expect(insertSnippet("", "Hello").text).toBe("Hello");
  });

  it("only takes a template subject on a new message", () => {
    expect(snippetSubject("Invoice", true)).toBe("Invoice");
    expect(snippetSubject("Invoice\n", true)).toBe("Invoice");
    expect(snippetSubject("Invoice", false)).toBeNull();
    expect(snippetSubject(" ", true)).toBeNull();
  });
});

describe("safe HTML and text rendering", () => {
  it("renders bold, italic, links, bullets and quotes", () => {
    const html = markdownToHtml("Hi **Ada** and *Bob*.\n\nSee [site](https://example.test).\n\n- one\n- two\n\n> quoted");
    expect(html).toBe(
      '<p>Hi <strong>Ada</strong> and <em>Bob</em>.</p><p>See <a href="https://example.test/" target="_blank" rel="noopener noreferrer">site</a>.</p><ul><li>one</li><li>two</li></ul><blockquote><p>quoted</p></blockquote>',
    );
    expect(markdownToText("Hi **Ada** and *Bob*.\n\nSee [site](https://example.test).\n\n- one\n- two\n\n> quoted")).toBe(
      "Hi Ada and Bob.\n\nSee site (https://example.test).\n\n- one\n- two\n\n> quoted",
    );
  });

  it("escapes HTML and blocks unsafe links", () => {
    const html = markdownToHtml(`<script>alert("x")</script> & <b>bold</b>\n[click](javascript:alert(1))\n<img src=x onerror=alert(1)>`);
    expect(html).not.toContain("<script");
    expect(html).not.toContain("<img");
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;");
    expect(html).toContain("click");
    expect(markdownToHtml("Quote \" and ' apostrophe")).toContain("&quot;");
  });

  it("turns plain text into paragraphs and flags only formatted messages", () => {
    expect(markdownToHtml("line one\nline two")).toBe("<p>line one<br>line two</p>");
    expect(markdownToText("line one\nline two")).toBe("line one\nline two");
    expect(hasFormatting("Just a note about foo_bar and 2 * 3")).toBe(false);
    expect(hasFormatting("**bold**")).toBe(true);
    expect(hasFormatting("- item")).toBe(true);
    expect(hasFormatting("> quote")).toBe(true);
    expect(hasFormatting("[x](https://x.test)")).toBe(true);
    expect(renderMailBody("**Hi**")).toEqual({ text: "Hi", html: "<p><strong>Hi</strong></p>" });
  });
});
