import { accessible, expect, makeForm, pageFor, respond, signIn, test, type Made } from "./kit";

/** Docket's other pages, each checked for accessibility. */
test("Docket's pages can be used by everyone", async ({ page, browser }) => {
  const form: Made = await makeForm(browser, "Pages", [{ id: "name", type: "text", label: "Your name" }, { id: "pick", type: "single_choice", label: "Which?", options: [{ value: "a", label: "A" }, { value: "b", label: "B" }] }]);
  await respond(browser, form.slug, "Flo");
  await signIn(page, "Maria");
  for (const path of ["/docket", "/docket/responses", "/docket/blocks", `/docket/forms/${form.id}/insights`, `/docket/forms/${form.id}/webhooks`]) {
    const res = await page.goto(path);
    expect(res!.status(), path).toBe(200);
    await expect(page.locator("h1").first()).toBeVisible();
    await accessible(page, path);
  }
  const anyone = await pageFor(browser);
  for (const path of ["/sign-in", "/f/household-benefits", "/privacy", "/terms"]) {
    await anyone.goto(path);
    await accessible(anyone, path);
  }
});
