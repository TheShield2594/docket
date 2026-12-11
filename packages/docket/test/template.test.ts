import { describe, expect, it } from "vitest";
import { findUnclosedPlaceholder, formatValue, hasPlaceholders, parseTemplate, renderTemplate } from "../src/logic";
import { ev } from "./helpers";

describe("parseTemplate", () => {
  it("splits text and placeholders with offsets", () => {
    expect(parseTemplate("Thanks, {{ first_name }}!")).toEqual([
      { type: "text", text: "Thanks, " },
      { type: "expr", source: "first_name", offset: 11, start: 8, end: 24 },
      { type: "text", text: "!" },
    ]);
  });

  it("handles adjacent placeholders, none, and unclosed ones", () => {
    expect(parseTemplate("{{a}}{{b}}").map((p) => p.type)).toEqual(["expr", "expr"]);
    expect(parseTemplate("plain")).toEqual([{ type: "text", text: "plain" }]);
    expect(parseTemplate("a {{b")).toEqual([{ type: "text", text: "a {{b" }]);
    expect(parseTemplate("")).toEqual([]);
  });

  it("hasPlaceholders and findUnclosedPlaceholder", () => {
    expect(hasPlaceholders("Hi {{name}}")).toBe(true);
    expect(hasPlaceholders("Hi {name}")).toBe(false);
    expect(findUnclosedPlaceholder("ok {{a}} then {{b")).toBe(14);
    expect(findUnclosedPlaceholder("ok {{a}}")).toBe(-1);
  });
});

describe("renderTemplate", () => {
  const data = { first_name: "Ada", n: 3, yes: true, picked: ["a", "b"], deps: [{ _rowId: "r" }] };
  const render = (text: string) => renderTemplate(text, (src) => ev(src, data));

  it("fills placeholders with formatted values", () => {
    expect(render("Thanks, {{first_name}}.")).toBe("Thanks, Ada.");
    expect(render("Household of {{n + 1}}")).toBe("Household of 4");
    expect(render("{{yes}} / {{not yes}}")).toBe("Yes / No");
    expect(render("You picked {{picked}}")).toBe("You picked a, b");
  });

  it("renders empty values and empty placeholders as nothing", () => {
    expect(render("Hi {{missing}}!")).toBe("Hi !");
    expect(render("Hi {{ }}!")).toBe("Hi !");
    expect(render("{{deps}}")).toBe("");
  });

  it("returns raw text for the renderer to escape", () => {
    expect(renderTemplate("{{x}}", () => "<b>")).toBe("<b>");
  });

  it("formatValue", () => {
    expect(formatValue(null)).toBe("");
    expect(formatValue(0)).toBe("0");
    expect(formatValue([1, null, "x"])).toBe("1, x");
    expect(formatValue({ _rowId: "r" })).toBe("");
  });
});
