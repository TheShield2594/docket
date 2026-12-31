// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FormRenderer, type FormRendererProps, type SubmitResult } from "../src/ui/renderer";
import { addRow, getAnswer, removeRow, setAnswer } from "../src/ui/renderer/answers";
import { domId, errorKey } from "../src/ui/renderer/dom";
import { formatCalculated, parseNumberInput } from "../src/ui/renderer/format";
import { answerText } from "../src/ui/renderer/receipt";
import { themeStyle, todayIn } from "../src/ui/renderer/theme";
import { validateFormDefinition } from "../src/validate";
import { formInput, householdInput } from "./helpers";

afterEach(cleanup);

function prepared(input: unknown) {
  const r = validateFormDefinition(input);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
}
const household = prepared(householdInput());

function setup(over: Partial<FormRendererProps> = {}, input: ReturnType<typeof prepared> = household) {
  const onSubmit = vi.fn(async (_s: unknown): Promise<SubmitResult> => ({ ok: true, title: "Thanks", message: "Received." }));
  const user = userEvent.setup();
  render(
    <FormRenderer
      definition={input.definition}
      order={input.order}
      today="2026-12-11"
      stamp="1.sig"
      honeypotName="dk_contact_extra"
      uploadUrl="/upload"
      onSubmit={onSubmit}
      {...over}
    />,
  );
  return { user, onSubmit };
}

async function fillAboutYou(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText("First name"), "Ada");
  await user.type(screen.getByLabelText("Last name"), "Okafor");
  await user.type(screen.getByLabelText("Email"), "ada@example.com");
  fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: "1958-03-14" } });
  await user.selectOptions(screen.getByLabelText("State"), "IN");
}

describe("renderer helpers", () => {
  it("map error keys to element IDs", () => {
    expect(domId("email")).toBe("dk-email");
    expect(domId("dependents[0].dep_school")).toBe("dk-dependents-0-dep_school");
    expect(domId("dependents[1]")).toBe("dk-dependents-1");
    expect(errorKey("dep_name", "dependents", 2)).toBe("dependents[2].dep_name");
    expect(errorKey("email")).toBe("email");
  });

  it("keep unanswered questions absent", () => {
    let a = setAnswer({}, { key: "name" }, "Ada");
    expect(a).toEqual({ name: "Ada" });
    a = setAnswer(a, { key: "name" }, "");
    expect(a).toEqual({});
    a = addRow(addRow({}, "kids", "r1"), "kids", "r2");
    a = setAnswer(a, { key: "kid", group: "kids", rowIndex: 1 }, "Sam");
    expect(getAnswer(a, { key: "kid", group: "kids", rowIndex: 1 })).toBe("Sam");
    expect(setAnswer(a, { key: "kid", group: "kids", rowIndex: 9 }, "x")).toBe(a);
    a = removeRow(a, "kids", 0);
    expect(a).toEqual({ kids: [{ _rowId: "r2", kid: "Sam" }] });
    expect(removeRow(a, "kids", 0)).toEqual({});
  });

  it("turn the theme into custom properties and know today's date where the form is", () => {
    expect(themeStyle(household.definition.theme)).toMatchObject({ "--dk-primary": "#2F5D50", "--dk-radius": "6px" });
    const late = new Date("2026-12-12T03:00:00Z");
    expect(todayIn("America/Indiana/Indianapolis", late)).toBe("2026-12-11");
    expect(todayIn(undefined, late)).toBe("2026-12-12");
  });

  it("read numbers as typed", () => {
    expect(parseNumberInput("2,400")).toBe(2400);
    expect(parseNumberInput(" -3.5 ")).toBe(-3.5);
    expect(parseNumberInput("")).toBe(undefined);
    expect(parseNumberInput("12abc")).toBe("12abc");
  });

  it("format calculated values", () => {
    const f = { id: "x", type: "calculated", label: "X", expr: "1" } as const;
    expect(formatCalculated(f, 1234.5)).toBe("1,234.5");
    expect(formatCalculated({ ...f, format: "currency", currency: "USD" }, 800)).toBe("$800.00");
    expect(formatCalculated({ ...f, format: "percent" }, 0.25)).toBe("25%");
    expect(formatCalculated({ ...f, format: "date" }, "2026-12-11")).toBe("December 11, 2026");
    expect(formatCalculated({ ...f, format: "text" }, 5)).toBe("5");
    expect(formatCalculated(f, true)).toBe("Yes");
    expect(formatCalculated(f, null)).toBe("");
    expect(formatCalculated({ ...f, format: "currency" }, "n/a")).toBe("n/a");
  });
});

describe("FormRenderer: steps", () => {
  it("keeps answers out of the address if it's sent before the script has loaded", () => {
    setup();
    expect(document.querySelector("form")!.method).toBe("post");
  });

  it("shows the first step with labelled fields and optional markers", () => {
    setup();
    expect(screen.getByText("Step 1 of 3")).toBeTruthy();
    expect(screen.getByRole("heading", { name: "About you" })).toBeTruthy();
    expect(screen.getByLabelText("Phone (optional)").getAttribute("type")).toBe("tel");
    expect(screen.getByLabelText("First name").getAttribute("autocomplete")).toBe("given-name");
    expect(screen.queryByRole("heading", { name: "Your household" })).toBe(null);
    expect(screen.queryByRole("button", { name: "Back" })).toBe(null);
  });

  it("lists what's missing in an error summary that links to each field", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("button", { name: "Continue" }));
    const summary = screen.getByRole("alert");
    expect(document.activeElement).toBe(summary);
    const links = within(summary).getAllByRole("link");
    expect(links.map((l) => l.getAttribute("href"))).toEqual(["#dk-first_name", "#dk-last_name", "#dk-email", "#dk-date_of_birth", "#dk-state"]);
    expect(links[0]!.textContent).toBe("First name: Answer this question.");
    const first = screen.getByLabelText("First name");
    expect(first.getAttribute("aria-invalid")).toBe("true");
    expect(first.getAttribute("aria-describedby")).toBe("dk-first_name-error");

    // Errors clear as they're fixed.
    await user.type(first, "Ada");
    expect(within(screen.getByRole("alert")).getAllByRole("link")).toHaveLength(4);
    expect(first.getAttribute("aria-invalid")).toBe(null);
  });

  it("works out calculated values and conditional content as people type", async () => {
    const { user } = setup();
    await fillAboutYou(user);
    // Age is a hidden calculation; the note that depends on it appears.
    expect(screen.queryByText("Age")).toBe(null);
    expect(screen.getByText(/65 or over/i)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: "1990-01-01" } });
    expect(screen.queryByText(/65 or over/i)).toBe(null);
  });

  it("moves through steps, focusing each new step's heading", async () => {
    const { user } = setup();
    await fillAboutYou(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.getByText("Step 2 of 3")).toBeTruthy();
    const heading = screen.getByRole("heading", { name: "Your household" });
    expect(document.activeElement).toBe(heading);
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("First name")).toHaveProperty("value", "Ada");
  });

  it("adds and removes repeating rows, with per-row conditions", async () => {
    const { user } = setup();
    await fillAboutYou(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(screen.queryByText("Dependent 1")).toBe(null);
    await user.click(screen.getByLabelText("Yes"));
    // A group that needs rows starts with one, and isn't marked optional.
    expect(screen.getByRole("group", { name: "Dependents" })).toBeTruthy();
    const row1 = screen.getByRole("group", { name: "Dependent 1" });
    await user.type(within(row1).getByLabelText("Full name"), "Sam");
    await user.selectOptions(within(row1).getByLabelText("Relationship"), "child");
    fireEvent.change(within(row1).getByLabelText("Date of birth"), { target: { value: "2014-09-02" } });
    expect(within(row1).getByLabelText("School attended")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Add another dependent" }));
    const row2 = screen.getByRole("group", { name: "Dependent 2" });
    await act(() => new Promise((r) => requestAnimationFrame(() => r(null))));
    expect(document.activeElement).toBe(within(row2).getByLabelText("Full name"));
    await user.selectOptions(within(row2).getByLabelText("Relationship"), "parent");
    expect(within(row2).queryByLabelText("School attended")).toBe(null);

    await user.click(within(row2).getByRole("button", { name: "Remove Dependent 2" }));
    expect(screen.queryByRole("group", { name: "Dependent 2" })).toBe(null);
    expect(screen.getByText("2")).toBeTruthy(); // household size
  });

  it("submits the answers and shows the confirmation", async () => {
    const { user, onSubmit } = setup();
    await fillAboutYou(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByLabelText("No"));
    await user.type(screen.getByLabelText("Total monthly household income"), "0");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByLabelText(/I confirm/));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).toHaveBeenCalledOnce();
    const sent = onSubmit.mock.calls[0]![0] as unknown as { answers: Record<string, unknown>; stamp: string; honeypot: string; proof: unknown };
    expect(sent).toMatchObject({ stamp: "1.sig", honeypot: "", proof: null });
    expect(sent.answers).toMatchObject({ first_name: "Ada", has_dependents: "no", monthly_income: 0, consent: true });
    expect(screen.getByRole("heading", { name: "Thanks" })).toBeTruthy();
  });

  it("shows errors the server finds and takes people to that step", async () => {
    const { user } = setup({
      onSubmit: async () => ({ ok: false, message: "Check your answers.", errors: [{ fieldId: "email", pageId: "about_you", key: "email", code: "invalid_email", message: "Enter a real email address." }] }),
    });
    await fillAboutYou(user);
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByLabelText("No"));
    await user.type(screen.getByLabelText("Total monthly household income"), "0");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByLabelText(/I confirm/));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const summary = await screen.findByRole("alert");
    expect(summary.textContent).toContain("Check your answers.");
    expect(summary.textContent).toContain("Email: Enter a real email address.");
    expect(screen.getByRole("heading", { name: "About you" })).toBeTruthy();
  });

  it("says so when sending fails, keeping the answers", async () => {
    const { user } = setup({ onSubmit: async () => Promise.reject(new Error("offline")) }, prepared(formInput([{ id: "n", type: "text", label: "Name" }])));
    await user.type(screen.getByLabelText("Name (optional)"), "Ada");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be sent/);
    expect(screen.getByLabelText("Name (optional)")).toHaveProperty("value", "Ada");
  });
});

describe("FormRenderer: single page and field types", () => {
  const one = prepared(
    formInput(
      [
        { id: "bio", type: "long_text", label: "About you", maxLength: 10, description: "A line or two." },
        { id: "pets", type: "multi_choice", label: "Pets", allowOther: true, options: [{ value: "cat", label: "Cat" }, { value: "dog", label: "Dog" }] },
        { id: "agree", type: "checkbox", label: "Terms", checkedLabel: "I agree", required: true },
        { id: "news", type: "checkbox", label: "Send me news" },
        { id: "cost", type: "number", label: "Cost", prefix: "$" },
        { id: "doc", type: "file", label: "Document", accept: ["application/pdf"], maxFiles: 2, maxSizeMb: 1 },
        { id: "total", type: "calculated", label: "Total", expr: "cost * 2", format: "currency", currency: "USD" },
        { id: "secret", type: "calculated", label: "Hidden", expr: "1", display: "hidden" },
        { id: "note", type: "content", label: "Before you start", body: "Line one\nline two\n\nSecond paragraph." },
      ],
      { title: "One page" },
    ),
  );

  it("scrolls on one page with a Submit button and a hidden honeypot", () => {
    setup({}, one);
    expect(screen.queryByText(/Step 1/)).toBe(null);
    expect(screen.getByRole("button", { name: "Submit" })).toBeTruthy();
    const honey = document.getElementById("dk_contact_extra")!;
    expect(honey.getAttribute("tabindex")).toBe("-1");
    expect(honey.closest("[aria-hidden=true]")).toBeTruthy();
    expect(screen.getByText("Second paragraph.")).toBeTruthy();
    expect(screen.queryByText("Hidden")).toBe(null);
  });

  it("counts characters, handles Other, checkboxes and numbers", async () => {
    const { user } = setup({}, one);
    await user.type(screen.getByLabelText("About you (optional)"), "Hello there!");
    expect(screen.getByText("2 characters too many")).toBeTruthy();
    await user.click(screen.getByLabelText("Dog"));
    await user.click(screen.getByLabelText("Other"));
    await user.type(screen.getByLabelText("Say what “Other” is"), "Newt");
    await user.click(screen.getByLabelText("Cat"));
    await user.click(screen.getByLabelText("Dog"));
    await user.click(screen.getByLabelText("I agree"));
    await user.type(screen.getByLabelText("Cost (optional)"), "1,250");
    expect(screen.getByText("$2,500.00")).toBeTruthy();
    await user.clear(screen.getByLabelText("Cost (optional)"));
    await user.type(screen.getByLabelText("Cost (optional)"), "abc");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const summary = screen.getByRole("alert");
    expect(summary.textContent).toContain("Cost: Enter a number.");
    expect(summary.textContent).toContain("About you: ");
  });

  it("uploads files, lists them, and removes them", async () => {
    const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const file = (init.body as FormData).get("file") as File;
      if (file.name === "bad.pdf") return new Response(JSON.stringify({ error: "That file is damaged." }), { status: 400 });
      return new Response(JSON.stringify({ fileId: `fil_${file.name}`, name: file.name, size: file.size, mimeType: file.type }));
    });
    vi.stubGlobal("fetch", fetchMock);
    const { user } = setup({}, one);
    const input = screen.getByLabelText("Document (optional)") as HTMLInputElement;
    expect(input.multiple).toBe(true);
    await user.upload(input, new File(["%PDF-1"], "pay.pdf", { type: "application/pdf" }));
    expect((await screen.findByRole("list", { name: "Uploaded files" })).textContent).toContain("pay.pdf");
    expect(fetchMock.mock.calls[0]![0]).toBe("/upload");

    await user.upload(screen.getByLabelText("Document (optional)"), new File(["x"], "bad.pdf", { type: "application/pdf" }));
    expect(await screen.findByText("That file is damaged.")).toBeTruthy();

    await user.upload(screen.getByLabelText("Document (optional)"), new File([new Uint8Array(2 * 1024 * 1024)], "big.pdf", { type: "application/pdf" }));
    expect(await screen.findByText(/bigger than 1 MB/)).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Remove pay.pdf" }));
    expect(screen.queryByRole("list", { name: "Uploaded files" })).toBe(null);
    vi.unstubAllGlobals();
  });

  it("solves the proof-of-work challenge in the background and sends it", async () => {
    const { createChallenge } = await import("../src/server/spam");
    const ch = createChallenge("k".repeat(32), { maxNumber: 300 });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(ch))));
    const tiny = prepared(formInput([{ id: "n", type: "text", label: "Name" }]));
    const { user, onSubmit } = setup({ challengeUrl: "/challenge" }, tiny);
    await vi.waitFor(async () => {
      await user.click(screen.getByRole("button", { name: "Submit" }));
      expect(onSubmit).toHaveBeenCalled();
    });
    expect((onSubmit.mock.calls[0]![0] as unknown as { proof: { challenge: string } }).proof.challenge).toBe(ch.challenge);
    vi.unstubAllGlobals();
  });
});

describe("FormRenderer: save and finish later", () => {
  const twoPages = prepared({
    schemaVersion: 1,
    title: "Two",
    pages: [
      { id: "a", title: "First", sections: [{ id: "s1", fields: [{ id: "n", type: "text", label: "Name" }] }] },
      { id: "b", title: "Second", sections: [{ id: "s2", fields: [{ id: "m", type: "text", label: "More" }] }] },
    ],
  });

  it("is offered only when the page can save", () => {
    setup({}, twoPages);
    expect(screen.queryByRole("button", { name: "Save and finish later" })).toBe(null);
  });

  it("saves, shows the private link and reuses the token for the next save and the submit", async () => {
    const onSave = vi.fn(async (_r: unknown) => ({ ok: true as const, token: "tok1", path: "/f/x/resume/tok1", expiresAt: "2027-01-11T10:00:00Z" }));
    const { user, onSubmit } = setup({ onSave }, twoPages);
    await user.type(screen.getByLabelText("Name (optional)"), "Ada");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Save and finish later" }));
    expect(onSave.mock.calls[0]![0]).toEqual({ lastFieldId: null, answers: { n: "Ada" }, lastPageId: "b", token: null, signed: null, prefilled: [], stamp: "1.sig", honeypot: "" });

    const panel = await screen.findByRole("status");
    expect(within(panel).getByRole("heading", { name: "Your answers are saved" })).toBeTruthy();
    expect(panel.textContent).toContain("keep it private");
    expect(screen.getByLabelText("Your private link")).toHaveProperty("value", "http://localhost:3000/f/x/resume/tok1");
    await user.click(within(panel).getByRole("button", { name: "Copy link" }));
    expect(await navigator.clipboard.readText()).toBe("http://localhost:3000/f/x/resume/tok1");
    expect(within(panel).getByRole("button", { name: "Copied" })).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Save and finish later" }));
    expect((onSave.mock.calls[1]![0] as { token: string }).token).toBe("tok1");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect((onSubmit.mock.calls[0]![0] as unknown as { resumeToken: string }).resumeToken).toBe("tok1");
  });

  it("says so when saving fails", async () => {
    const { user } = setup({ onSave: async () => ({ ok: false, message: "Saving is off for this form." }) }, twoPages);
    await user.click(screen.getByRole("button", { name: "Save and finish later" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Saving is off for this form.");
    cleanup();
    const second = setup({ onSave: async () => Promise.reject(new Error("offline")) }, twoPages);
    await second.user.click(screen.getByRole("button", { name: "Save and finish later" }));
    expect((await screen.findByRole("alert")).textContent).toMatch(/couldn't be saved/);
  });

  it("emails the link only when that's offered, and says how it went", async () => {
    const onSave = async () => ({ ok: true as const, token: "tok1", path: "/f/x/resume/tok1", expiresAt: "2027-01-11T10:00:00Z" });
    const plain = setup({ onSave }, twoPages);
    await plain.user.click(screen.getByRole("button", { name: "Save and finish later" }));
    await screen.findByLabelText("Your private link");
    expect(screen.queryByLabelText(/Email me this link/)).toBe(null);
    cleanup();

    const onEmailLink = vi.fn(async (r: { email: string }) => (r.email === "ada@example.org" ? { ok: true as const } : { ok: false as const, message: "Enter an email address like name@example.com." }));
    const { user, onSubmit } = setup({ onSave, onEmailLink }, twoPages);
    await user.click(screen.getByRole("button", { name: "Save and finish later" }));
    const box = await screen.findByLabelText(/Email me this link/);
    await user.type(box, "nope{Enter}");
    expect(await screen.findByText(/Enter an email address like/)).toBeTruthy();
    await user.clear(box);
    await user.type(box, "ada@example.org{Enter}");
    expect(await screen.findByText("Sent to ada@example.org.")).toBeTruthy();
    expect(onEmailLink.mock.calls.at(-1)![0]).toEqual({ email: "ada@example.org", token: "tok1", stamp: "1.sig", honeypot: "" });
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it("moves to the saved link as it appears, and not later while someone types", async () => {
    const late: FrameRequestCallback[] = [];
    const frames = vi.spyOn(window, "requestAnimationFrame").mockImplementation((f) => late.push(f));
    try {
      const { user } = setup({ onSave: async () => ({ ok: true as const, token: "tok1", path: "/f/x/resume/tok1", expiresAt: "2027-01-11T10:00:00Z" }), onEmailLink: async () => ({ ok: true as const }) }, twoPages);
      const save = screen.getByRole("button", { name: "Save and finish later" });
      await user.click(save);
      const box = await screen.findByLabelText(/Email me this link/);
      expect(document.activeElement?.className).toBe("dk-saved");
      await user.type(box, "a");
      late.forEach((f) => f(0));
      expect(document.activeElement).toBe(box);
      // Saving again goes there again.
      await user.click(save);
      await waitFor(() => expect(document.activeElement?.className).toBe("dk-saved"));
    } finally {
      frames.mockRestore();
    }
  });

  it("reopens a saved attempt on the page it was left on", async () => {
    const { user, onSubmit } = setup({ initialAnswers: { n: "Ada" }, initialPageId: "b", resumeToken: "tok9" }, twoPages);
    expect(screen.getByRole("heading", { name: "Second" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByLabelText("Name (optional)")).toHaveProperty("value", "Ada");
    await user.click(screen.getByRole("button", { name: "Continue" }));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect((onSubmit.mock.calls[0]![0] as unknown as { resumeToken: string }).resumeToken).toBe("tok9");
  });
});

describe("FormRenderer: confirmation and copy of answers", () => {
  const withReceipt = (includeAnswers: boolean) =>
    prepared(
      formInput(
        [
          { id: "name", type: "text", label: "Name", required: true },
          { id: "colour", type: "single_choice", label: "Colour", allowOther: true, options: [{ value: "r", label: "Red" }] },
          { id: "pets", type: "multi_choice", label: "Pets", options: [{ value: "cat", label: "Cat" }, { value: "dog", label: "Dog" }] },
          { id: "agree", type: "checkbox", label: "Terms", checkedLabel: "I agree" },
          { id: "news", type: "checkbox", label: "News" },
          { id: "age", type: "number", label: "Age" },
          { id: "rent", type: "number", label: "Rent", prefix: "$", suffix: "a month" },
          { id: "born", type: "date", label: "Born" },
          { id: "double", type: "calculated", label: "Double age", expr: "age * 2" },
          { id: "secret", type: "calculated", label: "Secret", expr: "1", display: "hidden" },
          { id: "intro", type: "content", body: "Read this." },
          {
            id: "kids",
            type: "group",
            label: "Children",
            rowLabel: "Child {{ kid }}",
            fields: [
              { id: "kid", type: "text", label: "Child's name" },
              { id: "doc", type: "file", label: "Certificate" },
            ],
          },
          { id: "none", type: "group", label: "Vehicles", fields: [{ id: "car", type: "text", label: "Car" }] },
        ],
        { settings: { receipt: { enabled: true, includeAnswers } } },
      ),
    );

  it("shows the reference and a printable list of the answers", async () => {
    const print = vi.fn();
    vi.stubGlobal("print", print);
    const answers = {
      name: "Ada",
      colour: "_other",
      colour_other: "Teal",
      pets: ["cat", "dog"],
      agree: true,
      news: false,
      age: 40,
      rent: 1250,
      born: "1986-03-14",
      kids: [{ _rowId: "r1", kid: "Sam", doc: [{ fileId: "fil_1", name: "birth.pdf", size: 1, mimeType: "application/pdf" }] }],
    };
    const { user } = setup(
      { initialAnswers: answers, notice: <p>Welcome back.</p>, onSubmit: async () => ({ ok: true, title: "Thanks", message: "Got it.", reference: "7F3K-9Q2M" }) },
      withReceipt(true),
    );
    expect(screen.getByText("Welcome back.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.queryByText("Welcome back.")).toBe(null);
    expect(screen.getByRole("status").textContent).toContain("Your reference is 7F3K-9Q2M");
    const copy = screen.getByRole("region", { name: "Your answers" });
    const pairs = Array.from(copy.querySelectorAll(".dk-receipt__item")).map((el) => [el.querySelector("dt")!.textContent, el.querySelector("dd")!.textContent]);
    expect(pairs).toEqual([
      ["Name", "Ada"],
      ["Colour", "Other: Teal"],
      ["Pets", "Cat, Dog"],
      ["Terms", "I agree"],
      ["News", "No"],
      ["Age", "40"],
      ["Rent", "$1,250 a month"],
      ["Born", "March 14, 1986"],
      ["Double age", "80"],
      ["Children", "Child SamChild's nameSamCertificatebirth.pdf"],
      ["Child's name", "Sam"],
      ["Certificate", "birth.pdf"],
      ["Vehicles", "Not answered"],
    ]);
    await user.click(screen.getByRole("button", { name: "Print or save as PDF" }));
    expect(print).toHaveBeenCalled();
    vi.unstubAllGlobals();
  });

  it("can offer a copy without the answers, and nothing when receipts are off", async () => {
    const { user } = setup({ initialAnswers: { name: "Ada" } }, withReceipt(false));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("region", { name: "Keep a copy" })).toBeTruthy();
    expect(document.querySelector(".dk-receipt")).toBe(null);
    cleanup();
    const plain = setup({ initialAnswers: { n: "Ada" } }, prepared(formInput([{ id: "n", type: "text", label: "Name" }])));
    await plain.user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.queryByRole("region")).toBe(null);
    expect(screen.getByRole("status").textContent).not.toContain("reference");
  });
});

describe("answer text", () => {
  it("reads unanswered and odd values plainly", () => {
    const choice = { id: "c", type: "single_choice", label: "C", options: [{ value: "a", label: "A" }] } as never;
    expect(answerText(choice, {})).toBe("Not answered");
    expect(answerText(choice, { c: "zzz" })).toBe("zzz");
    expect(answerText(choice, { c: "_other" })).toBe("Other");
    expect(answerText({ id: "m", type: "multi_choice", label: "M", options: [] } as never, { m: [] })).toBe("Not answered");
    expect(answerText({ id: "f", type: "file", label: "F" } as never, { f: [] })).toBe("Not answered");
    expect(answerText({ id: "t", type: "text", label: "T" } as never, { t: ["a", "b"] })).toBe("a, b");
    expect(answerText({ id: "n", type: "number", label: "N" } as never, { n: "12x" })).toBe("12x");
    expect(answerText({ id: "d", type: "date", label: "D" } as never, { d: "2026-13-45" })).toBe("2026-13-45");
    expect(answerText({ id: "d", type: "date", label: "D" } as never, { d: "soon" })).toBe("soon");
  });
});
