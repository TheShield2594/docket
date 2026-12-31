import { accessible, expect, makeForm, respond, signIn, test } from "./kit";

const SETTINGS = { docket: { statuses: ["new", "review"], outcomes: ["approved", "declined"], reasonRequiredFor: ["declined"] } };

test("work on a response, from arriving to closed", async ({ page, browser }) => {
  const form = await makeForm(browser, "Case", [{ id: "name", type: "text", label: "Your name" }], SETTINGS);
  await respond(browser, form.slug, "Bea");
  await signIn(page, "James");
  await page.goto(`/docket/responses?form=${form.id}`);
  await accessible(page, "the inbox");
  await page.getByRole("link", { name: /Bea/ }).first().click();
  await expect(page.locator(".rd-answers")).toContainText("Bea");
  await accessible(page, "a response");

  const activity = page.locator(".rd-activity");
  await page.locator("#status").selectOption("review");
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(activity).toContainText("Review");
  await page.getByRole("button", { name: "Assign to me" }).click();
  await expect(page.locator("#assignee")).toHaveValue("usr_dev_james");
  await page.getByLabel("Add a note").fill("Looks fine.");
  await page.getByRole("button", { name: "Add note" }).click();
  await expect(page.locator(".rd-notes")).toContainText("Looks fine.");
  await page.getByRole("radio", { name: /Declined/ }).check();
  await page.getByRole("button", { name: "Record decision" }).click();
  // Not saved without a reason, and it says so.
  await expect(page.getByRole("alert").filter({ hasText: /reason/i })).toBeVisible();
  await page.getByRole("radio", { name: /Approved/ }).check();
  await page.getByRole("button", { name: "Record decision" }).click();
  await expect(page.getByRole("button", { name: "Undo the decision" })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();
  await expect(page.getByRole("button", { name: "Reopen" })).toBeVisible();
  await accessible(page, "a closed response");
});

test("move several at once, and download them", async ({ page, browser }) => {
  const form = await makeForm(browser, "Batch", [{ id: "name", type: "text", label: "Your name" }], SETTINGS);
  await Promise.all(["Cleo", "=Dan"].map((name) => respond(browser, form.slug, name)));
  await signIn(page, "James");
  await page.goto(`/docket/responses?form=${form.id}`);
  await expect(page.locator(".ib-select input")).not.toHaveCount(0);
  await page.waitForLoadState("networkidle");
  for (const box of await page.locator("tbody .ib-select input").all()) await box.check();
  await page.getByLabel("Move to").selectOption({ label: "Review" });
  await page.getByRole("button", { name: "Move", exact: true }).click();
  await expect(page.getByText("Moved 2 responses.")).toBeVisible();

  const get = (format: string) => page.request.get(`/api/docket/forms/${form.id}/responses?format=${format}`);
  const csv = await (await get("csv")).text();
  expect(csv).toContain("Cleo");
  // Never a formula, in a spreadsheet.
  expect(csv).toContain("'=Dan");
  expect(JSON.stringify(await (await get("json")).json())).toContain("Cleo");
});
