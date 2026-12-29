import { expect, it } from "vitest";
import { embedCode } from "../lib/embed-code";

it("makes a plain frame, and keeps the form's title inside its attribute", () => {
  const code = embedCode("https://forms.example.org/", "my-form", `Tom & "Jo" <script>`);
  expect(code).toContain('src="https://forms.example.org/embed/my-form"');
  expect(code).toContain('title="Tom &amp; &quot;Jo&quot; &lt;script&gt;"');
  expect(code).not.toContain("<script");
});
