import { accessible, expect, makeForm, signIn, test } from "./kit";

test("change a form, save it, and publish it", async ({ page, browser }) => {
  const form = await makeForm(browser, "Joining", [{ id: "name", type: "text", label: "Your name" }]);
  await signIn(page, "James");
  await page.goto(`/docket/forms/${form.id}`);
  const outline = page.getByRole("navigation", { name: "Form outline" });
  await outline.getByRole("button", { name: /Your name/ }).click();
  await page.getByLabel("Question", { exact: true }).fill("What should we call you?");
  await expect(page.getByRole("region", { name: "Try it" })).toContainText("What should we call you?");
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByLabel("Question", { exact: true })).toHaveValue("Your name");
  await page.getByRole("button", { name: "Redo" }).click();
  await accessible(page, "the builder");
  await page.getByRole("button", { name: "Save draft" }).click();
  await expect(page.getByText("Saved.", { exact: true })).toBeVisible();

  // Nobody sees it before it's published.
  const live = () => page.request.get(`/f/${form.slug}`).then((r) => r.text());
  expect(await live()).not.toContain("What should we call you?");
  await page.reload();
  await page.getByRole("button", { name: /Publish version 2/ }).click();
  await expect(page.getByText(/is live/)).toBeVisible();
  expect(await live()).toContain("What should we call you?");
});

test("each tab of the builder can be used by everyone", async ({ page, browser }) => {
  const form = await makeForm(browser, "Tabs", [{ id: "name", type: "text", label: "Your name" }]);
  await signIn(page, "James");
  await page.goto(`/docket/forms/${form.id}`);
  const tabs = page.getByRole("tablist").first().getByRole("tab");
  await expect(tabs.first()).toBeVisible();
  for (const tab of await tabs.all()) {
    await tab.click();
    await accessible(page, `the builder's ${await tab.innerText()} tab`);
  }
});
