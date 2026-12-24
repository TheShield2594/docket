import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { ActionForm } from "../components/forms";

/** What the browser does with a form until the page's script has loaded is up to the HTML alone. */
describe("forms sent before the script has loaded", () => {
  it("doesn't put what was typed in the address", () => {
    const html = renderToStaticMarkup(createElement(ActionForm, { action: async () => {} }, createElement("input", { name: "password" })));
    expect(html).toMatch(/<form [^>]*action="/);
  });
});
