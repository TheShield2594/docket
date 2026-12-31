import { expect, makeForm, test } from "./kit";

/** People fill in forms on slow phones, so what only the team or the server needs mustn't end up in front of them. */
test("the page for filling in a form stays small", async ({ page, browser }) => {
  const form = await makeForm(browser, "Small", [{ id: "phone", type: "phone", label: "Your phone" }]);
  const scripts: { url: string; body: string }[] = [];
  const reading: Promise<void>[] = [];
  page.on("response", (r) => {
    if (r.request().resourceType() === "script") reading.push(r.text().then((body) => void scripts.push({ url: r.url(), body })));
  });
  await page.goto(`/f/${form.slug}`, { waitUntil: "networkidle" });
  await Promise.all(reading);
  expect(scripts.length).toBeGreaterThan(0);
  const all = scripts.map((s) => s.body).join("\n");
  // Phone numbers are checked on the server, as what's known of every country's is big. Yjs, editors and calls are the team's.
  for (const [what, sign] of [["phone numbers' metadata", "country_calling_codes"], ["the builder", "Form outline"], ["Yjs", "Yjs was already imported"], ["LiveKit", "livekit"]] as const) expect(all.includes(sign), `${what} in the page`).toBe(false);
  expect(Math.round(all.length / 1024), "kilobytes of script, before compression").toBeLessThan(750);
});
