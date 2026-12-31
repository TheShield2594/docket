import { accessible, expect, makeForm, openForm, outsiders, PDF, pageFor, test } from "./kit";

const FIELDS = [
  { id: "name", type: "text", label: "Your name", required: true },
  { id: "email", type: "email", label: "Your email" },
  { id: "phone", type: "phone", label: "Your phone" },
  { id: "why", type: "long_text", label: "Why are you applying?", visibleIf: 'name != ""' },
  { id: "proof", type: "file", label: "Proof" },
];

test("fill in, save, come back, and send, with nothing asked of anyone else", async ({ page, browser }) => {
  const form = await makeForm(browser, "Grant", FIELDS);
  const others = await outsiders(page);
  await openForm(page, form.slug);
  await accessible(page, "a form");

  await page.getByRole("button", { name: "Submit" }).click();
  await expect(page.getByText("There is a problem")).toBeVisible();
  await accessible(page, "a form with a problem");

  await page.getByLabel("Your name").fill("Ada Example");
  await page.getByLabel("Why are you applying?").fill("To learn.");
  await page.getByRole("button", { name: "Save and finish later" }).click();
  const link = await page.locator(".dk-saved input").first().inputValue();
  await accessible(page, "a saved form");

  // On another device, say.
  const later = await pageFor(browser);
  const others2 = await outsiders(later);
  await later.goto(link);
  await expect(later.getByLabel("Your name")).toHaveValue("Ada Example");
  await expect(later.getByLabel("Why are you applying?")).toHaveValue("To learn.");
  await later.locator("input[type=file]").setInputFiles(PDF);
  await expect(later.getByRole("button", { name: /Remove.*pay slip.pdf/ })).toBeVisible();
  await later.waitForTimeout(3500);
  await later.getByRole("button", { name: "Submit" }).click();
  await expect(later.getByText("Thank you")).toBeVisible();
  await accessible(later, "a sent form");
  expect(await others()).toEqual([]);
  expect(await others2()).toEqual([]);

  // The team gets all of it, and the file as it was, only ever to download.
  const team = await pageFor(browser, "James");
  await team.goto(`/docket/responses?form=${form.id}`);
  await team.getByRole("link", { name: /Ada Example/ }).first().click();
  await expect(team.locator(".rd-answers")).toContainText("To learn.");
  const file = await team.getByRole("link", { name: "pay slip.pdf" }).getAttribute("href");
  const got = await team.request.get(file!);
  expect([got.status(), got.headers()["content-type"], await got.text()]).toEqual([200, "application/octet-stream", "%PDF-1.4 a pay slip"]);
  expect((await later.request.get(file!)).status()).toBe(403);
});

test("one question at a time", async ({ page, browser }) => {
  const form = await makeForm(browser, "Steps", FIELDS, { display: { mode: "one_at_a_time", progress: "bar" } });
  const others = await outsiders(page);
  await page.setViewportSize({ width: 390, height: 780 });
  await openForm(page, form.slug);
  await accessible(page, "a form with one question at a time");
  await page.getByLabel("Your name").fill("Ada");
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Your email")).toBeVisible();
  expect(await others()).toEqual([]);
});

test("a script from somewhere else is noticed, even one the page's policy stops", async ({ page, browser }) => {
  const form = await makeForm(browser, "Tracked", FIELDS);
  const others = await outsiders(page);
  await page.route(`**/f/${form.slug}`, async (route) => {
    const real = await route.fetch();
    await route.fulfill({ response: real, body: (await real.text()).replace("</head>", '<script src="https://tracker.example/t.js" async></script></head>') });
  });
  await page.goto(`/f/${form.slug}`);
  await expect.poll(others).toContainEqual(expect.stringContaining("tracker.example"));
});

test("two people fill in one form in turn", async ({ page, browser }) => {
  const form = await makeForm(browser, "Reference", [], { participants: [{ id: "applicant", label: "Applicant", sections: ["about"], seesEarlier: false }, { id: "employer", label: "Employer", sections: ["job"], seesEarlier: false }] }, [
    { id: "p1", title: "You", sections: [{ id: "about", title: "About you", fields: [{ id: "name", type: "text", label: "Your name", required: true }, { id: "diary", type: "text", label: "Private thing" }] }] },
    { id: "p2", title: "Job", sections: [{ id: "job", title: "{{ name }}'s job", fields: [{ id: "hours", type: "number", label: "Hours", required: true }] }] },
  ]);
  await openForm(page, form.slug);
  expect(await page.content()).not.toContain("Hours");
  await page.getByLabel("Your name").fill("Ada");
  await page.getByLabel("Private thing").fill("zebra");
  await page.getByRole("button", { name: "Submit" }).click();
  const link = await page.getByLabel("Private link for Employer").inputValue();
  const next = await pageFor(browser);
  const others = await outsiders(next);
  await next.goto(link);
  await expect(next.getByText("Ada's job")).toBeVisible();
  for (const secret of ["zebra", "Private thing"]) expect(await next.content()).not.toContain(secret);
  await accessible(next, "the next person's part");
  await next.getByLabel("Hours").fill("12");
  await next.waitForTimeout(3500);
  await next.getByRole("button", { name: "Submit" }).click();
  await expect(next.locator(".dk-confirmation")).toBeVisible();
  expect(await others()).toEqual([]);
});
