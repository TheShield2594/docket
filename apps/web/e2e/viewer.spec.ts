import { accessible, expect, makeForm, respond, signIn, test } from "./kit";

test("someone who can only look can change nothing", async ({ page, browser }) => {
  const form = await makeForm(browser, "Look", [{ id: "name", type: "text", label: "Your name" }]);
  await respond(browser, form.slug, "Eve");
  await signIn(page, "Lena");
  await page.goto("/docket");
  await expect(page.getByRole("button", { name: /Import|New form|Create/ })).toHaveCount(0);
  await accessible(page, "forms, for a viewer");

  await page.goto(`/docket/forms/${form.id}`);
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.getByRole("button", { name: /Save draft|Publish|Close|Delete/ })).toHaveCount(0);

  await page.goto(`/docket/responses?form=${form.id}`);
  await expect(page.locator(".ib-select input")).toHaveCount(0);
  await page.getByRole("link", { name: /Eve/ }).first().click();
  await expect(page.locator(".rd-answers")).toContainText("Eve");
  for (const name of ["Move", "Assign", "Assign to me", "Add note", "Record decision", "Close"]) await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);

  // Nor by asking for it another way.
  expect((await page.request.get(`/api/docket/forms/${form.id}/responses?format=csv`)).status()).toBe(403);
  expect((await page.request.get(`/api/docket/forms/${form.id}/export`)).status()).toBe(200);
});
