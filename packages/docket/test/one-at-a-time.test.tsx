// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { processSubmission } from "../src/engine/submit";
import { diffForPublish } from "../src/schema";
import { FormRenderer, type FormRendererProps, type SubmitResult } from "../src/ui/renderer";
import { validateFormDefinition } from "../src/validate";
import { formInput, householdInput } from "./helpers";

afterEach(cleanup);
type Input = Record<string, unknown>;
const prepared = (input: unknown) => {
  const r = validateFormDefinition(input);
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  return r;
};
const inMode = (input: Input, mode: string) => prepared({ ...input, settings: { ...(input.settings as object), display: { mode } } });

function show(input: ReturnType<typeof prepared>, over: Partial<FormRendererProps> = {}) {
  const onSubmit = vi.fn(async (_s: { answers: Record<string, unknown> }): Promise<SubmitResult> => ({ ok: true, title: "Thanks", message: "Received." }));
  render(<FormRenderer definition={input.definition} order={input.order} today="2026-12-11" stamp="1.sig" honeypotName="hp" uploadUrl="/upload" onSubmit={onSubmit as never} {...over} />);
  return { user: userEvent.setup(), onSubmit };
}
const heading = () => screen.getByRole("heading", { level: 2, name: /^Question|^Before/ });
const next = () => screen.getByRole("button", { name: /Continue|Submit/ });

const small = formInput(
  [
    { id: "hello", type: "content", body: "Some words first." },
    { id: "name", type: "text", label: "Name", required: true },
    { id: "why", type: "long_text", label: "Why" },
    { id: "kids", type: "group", label: "Children", rowLabel: "{{ kid }}", maxRows: 2, fields: [{ id: "kid", type: "text", label: "Child's name", required: true }] },
    { id: "more", type: "checkbox", label: "More" },
    { id: "extra", type: "text", label: "Extra", required: true, visibleIf: "more" },
    { id: "bye", type: "content", body: "Nearly done." },
  ],
  {},
) as Input;

describe("one question at a time", () => {
  it("can be done with the keyboard alone, moving focus to each question's heading", async () => {
    const { user, onSubmit } = show(inMode(small, "one_at_a_time"));
    // Text goes with the question after it.
    expect(screen.getByText("Some words first.")).toBeTruthy();
    expect(heading().textContent).toContain("Question 1 of 4");
    expect(screen.queryByLabelText(/^Why/)).toBeNull();
    await user.tab();
    expect(document.activeElement).toBe(screen.getByLabelText("Name"));
    await user.keyboard("{Enter}");
    // Nothing yet, so it stays and says why.
    expect(within(screen.getByRole("alert")).getAllByRole("listitem")).toHaveLength(1);
    await user.click(screen.getByLabelText("Name"));
    await user.keyboard("Ada{Enter}");
    expect(heading().textContent).toContain("Question 2 of 4");
    expect(document.activeElement).toBe(heading());
    await user.tab();
    await user.keyboard("One{Shift>}{Enter}{/Shift}Two{Enter}");
    expect(heading().textContent).toContain("Question 3 of 4");

    // Rows are asked one by one, each a step of its own.
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(document.activeElement).toBe(heading());
    await user.tab();
    await user.keyboard("Sam");
    await user.click(screen.getByRole("button", { name: "Add another" }));
    expect(heading().textContent).toContain("Question 4 of 5");
    expect(screen.getAllByLabelText("Child's name")).toHaveLength(1);
    await user.type(screen.getByLabelText("Child's name"), "Jo");
    await user.click(screen.getByRole("button", { name: "Back" }));
    expect((screen.getByLabelText("Child's name") as HTMLInputElement).value).toBe("Sam");
    expect(screen.getByRole("button", { name: "Add another", hidden: true }).closest("p")!.hidden).toBe(true);
    await user.click(next());
    await user.click(next());

    // An answer brings in another question.
    await user.click(screen.getByLabelText(/More/));
    expect(heading().textContent).toContain("Question 5 of 6");
    await user.click(next());
    await user.type(screen.getByLabelText("Extra"), "x");
    await user.click(next());
    expect(heading().textContent).toContain("Before you go on");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const sent = onSubmit.mock.calls[0]![0].answers;
    expect(sent).toMatchObject({ name: "Ada", why: "One\nTwo", kids: [{ kid: "Sam" }, { kid: "Jo" }], more: true, extra: "x" });
  });

  it("lists everything wrong when it's sent, and leads to each", async () => {
    const { user } = show(inMode(small, "one_at_a_time"), { initialAnswers: { more: true, kids: [{ _rowId: "a" }, { _rowId: "b", kid: "Jo" }] }, initialFieldId: "bye" });
    await user.click(screen.getByRole("button", { name: "Submit" }));
    const links = within(screen.getByRole("alert")).getAllByRole("link");
    expect(links.map((l) => l.textContent)).toEqual([expect.stringMatching(/^Name/), expect.stringMatching(/^Child's name/), expect.stringMatching(/^Extra/)]);
    expect(screen.getByLabelText("Name")).toBeTruthy();
    await user.click(links[2]!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Extra")));
    await user.click(within(screen.getByRole("alert")).getAllByRole("link")[1]!);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByLabelText("Child's name")));
  });

  it("remembers the question when saved, and comes back to it", async () => {
    const onSave = vi.fn(async () => ({ ok: true as const, token: "t", path: "/f/x/resume/t", expiresAt: "2027-01-01T00:00:00Z" }));
    const { user } = show(inMode(small, "one_at_a_time"), { onSave, initialAnswers: { name: "Ada" }, initialFieldId: "why" });
    expect(screen.getByLabelText(/^Why/)).toBeTruthy();
    await user.click(next());
    await user.click(screen.getByRole("button", { name: "Save and finish later" }));
    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ lastFieldId: "kids", lastPageId: "p1" }));
  });

  it("stores the same as the other layouts", async () => {
    const stored: unknown[] = [];
    const household = householdInput() as Input;
    const onePage = { ...household, pages: [{ id: "all", sections: (household.pages as { sections: unknown[] }[]).flatMap((p) => p.sections) }] };
    for (const input of [inMode(household, "auto"), inMode(onePage, "auto"), inMode(household, "one_at_a_time")]) {
      const { user, onSubmit } = show(input);
      const fill: Record<string, () => unknown> = {
        "First name": () => user.type(screen.getByLabelText("First name"), "Ada"),
        "Last name": () => user.type(screen.getByLabelText("Last name"), "Okafor"),
        Email: () => user.type(screen.getByLabelText("Email"), "ada@example.com"),
        "Date of birth": () => fireEvent.change(screen.getByLabelText("Date of birth"), { target: { value: "1958-03-14" } }),
        State: () => user.selectOptions(screen.getByLabelText("State"), "IN"),
        No: () => user.click(screen.getByLabelText("No")),
        income: () => user.type(screen.getByLabelText(/income/i, { selector: "input[inputmode]" }), "0"),
        consent: () => user.click(screen.getByRole("checkbox")),
      };
      const there: Record<string, () => unknown> = { No: () => screen.queryByLabelText("No"), income: () => screen.queryByLabelText(/income/i, { selector: "input[inputmode]" }), consent: () => screen.queryByRole("checkbox") };
      for (let i = 0; i < 20 && !onSubmit.mock.calls.length; i++) {
        for (const [k, run] of Object.entries(fill)) {
          if (!(there[k] ?? (() => screen.queryByLabelText(k)))()) continue;
          await run();
          delete fill[k];
        }
        await user.click(next());
      }
      expect(Object.keys(fill)).toEqual([]);
      const out = processSubmission({ definition: input.definition, index: prepared(household).index, order: input.order }, onSubmit.mock.calls[0]![0].answers, { today: "2026-12-11" });
      if (!out.ok) throw new Error(JSON.stringify(out.errors));
      stored.push(out.data);
      cleanup();
    }
    expect(stored[1]).toEqual(stored[0]);
    expect(stored[2]).toEqual(stored[0]);
  });

  it("is only a change of layout when published", () => {
    expect(diffForPublish([inMode(small, "auto").definition], inMode(small, "one_at_a_time").definition).changes).toEqual([]);
  });
});

describe("sending while a file is on its way", () => {
  it("waits for it, so that it isn't left out", async () => {
    let arrive!: (r: unknown) => void;
    vi.stubGlobal("fetch", vi.fn(() => new Promise((r) => (arrive = r))));
    const onSave = vi.fn();
    const { user, onSubmit } = show(prepared(formInput([{ id: "doc", type: "file", label: "Document" }])), { onSave });
    await user.upload(screen.getByLabelText("Document (optional)"), new File(["%PDF-1"], "pay.pdf", { type: "application/pdf" }));
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(screen.getByRole("alert").textContent).toContain("still uploading");
    await user.click(screen.getByRole("button", { name: "Save and finish later" }));
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onSave).not.toHaveBeenCalled();
    arrive({ ok: true, json: async () => ({ fileId: "fil_1", name: "pay.pdf", size: 6, mimeType: "application/pdf" }) });
    await screen.findAllByText("pay.pdf");
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit.mock.calls[0]![0].answers).toMatchObject({ doc: [{ fileId: "fil_1" }] });
    vi.unstubAllGlobals();
  });
});
