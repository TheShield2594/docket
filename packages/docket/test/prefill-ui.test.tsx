// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateForm } from "../src/engine";
import { Builder } from "../src/ui/builder";
import { AnswerList, FormRenderer, type FormRendererProps, type RendererSubmission, type SaveRequest, type SaveResult, type SubmitResult } from "../src/ui/renderer";
import { validateFormDefinition } from "../src/validate";
import { form, formInput } from "./helpers";

afterEach(cleanup);
type Fields = Parameters<typeof formInput>[0];
const fields: Fields = [
  { id: "ref", type: "dropdown", label: "Case", required: true, options: [{ value: "c1", label: "Case <1>" }], prefill: { locked: true } },
  { id: "extra", type: "text", label: "Extra", prefill: { locked: true } },
  { id: "name", type: "text", label: "Name", prefill: { param: "name" } },
  { id: "town", type: "text", label: "Town", prefill: { param: "town" } },
];

function show(props: Partial<FormRendererProps>) {
  const r = validateFormDefinition(formInput(fields));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const onSubmit = vi.fn(async (_s: RendererSubmission): Promise<SubmitResult> => ({ ok: true, title: "Thanks", message: "Got it." }));
  const onSave = vi.fn(async (_s: SaveRequest): Promise<SaveResult> => ({ ok: false, message: "No." }));
  render(<FormRenderer definition={r.definition} order={r.order} today="2026-12-12" stamp="" honeypotName="h" uploadUrl="/up" onSubmit={onSubmit} onSave={onSave} {...props} />);
  return { user: userEvent.setup(), onSubmit, onSave, prepared: r };
}

describe("a prefilled form", () => {
  it("shows locked answers without a control, and says what's still as it was", async () => {
    const { user, onSubmit, onSave } = show({ initialAnswers: { ref: "c1", name: "Ada", town: "Leeds" }, prefill: { fields: ["ref", "name", "town"], signed: "a.b" } });
    expect(within(screen.getByRole("group", { name: "Case" })).getByText("Case <1>")).toBeTruthy();
    expect(screen.queryByRole("combobox")).toBe(null);
    expect(screen.queryByText("Extra")).toBe(null);
    await user.type(screen.getByLabelText(/Name/), "!");
    await user.click(screen.getByRole("button", { name: /finish later/ }));
    expect(onSave.mock.calls[0]![0]).toMatchObject({ signed: "a.b", prefilled: ["ref", "town"] });
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit.mock.calls[0]![0]).toMatchObject({ signed: "a.b", prefilled: ["ref", "town"], answers: { name: "Ada!" } });
  });
  it("says where to get a locked answer from if there's none", async () => {
    const { user, onSubmit } = show({});
    expect(screen.getByText(/filled in by the link you were sent/)).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Submit" }));
    expect(onSubmit).not.toHaveBeenCalled();
    const link = screen.getByRole("link", { name: /Open the form from the link you were sent/ });
    expect(document.querySelector(link.getAttribute("href")!)).toBe(screen.getByRole("group", { name: "Case" }));
  });
  it("takes its parameters out of the address bar, and leaves the rest", async () => {
    window.history.replaceState(null, "", "/f/x?name=Ada&keep=1&p=a.b#there");
    show({ prefill: { fields: [], params: ["p", "name", "town"] } });
    await waitFor(() => expect(window.location.search).toBe("?keep=1"));
    expect(window.location.hash).toBe("#there");
  });
  it("can be tried out in the builder", () => {
    show({ uploadUrl: "" });
    expect(screen.getByRole("combobox")).toBeTruthy();
  });
});

it("tells the team which answers came with the link", () => {
  const r = validateFormDefinition(formInput([...fields, { id: "utm", type: "hidden", label: "Source" }]));
  if (!r.ok) throw new Error();
  const state = evaluateForm(r, { ref: "c1", name: "Ada", town: "Leeds", utm: "news" }, { today: "2026-12-12" });
  const { rerender } = render(<AnswerList prepared={r} state={state} team={{ prefilled: ["ref", "name", "utm"] }} />);
  expect(screen.getAllByText("From a signed link")).toHaveLength(1);
  expect(screen.getAllByText("Prefilled")).toHaveLength(1);
  rerender(<AnswerList prepared={r} state={state} />);
  expect(screen.queryByText("Prefilled")).toBe(null);
});

it("is set up in the builder", async () => {
  const user = userEvent.setup();
  const onSave = vi.fn(async (_d: unknown, _at: string) => ({ ok: true as const, draftUpdatedAt: "x", errors: [], warnings: [] }));
  render(<Builder initial={form([{ id: "mail", type: "email", label: "Mail" }, { id: "sig", type: "signature", label: "Sign" }])} draftUpdatedAt="y" publishedIds={[]} onSave={onSave} onSaved={() => {}} />);
  const outline = within(screen.getByRole("navigation", { name: "Form outline" }));
  const saved = async () => {
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    return (onSave.mock.calls.at(-1)![0] as ReturnType<typeof form>).pages[0]!.sections[0]!.fields[0];
  };
  await user.click(outline.getByRole("button", { name: /^Mail/ }));
  await user.type(screen.getByLabelText("Read from the link"), "email");
  await user.selectOptions(screen.getByLabelText("Fill in from their account"), "email");
  expect(await saved()).toMatchObject({ prefill: { param: "email", user: "email" } });
  await user.click(screen.getByLabelText(/Only from a signed link/));
  expect(screen.queryByLabelText("Read from the link")).toBe(null);
  expect((await saved()) as unknown).toMatchObject({ prefill: { locked: true } });
  await user.click(screen.getByLabelText(/Only from a signed link/));
  expect(await saved()).not.toHaveProperty("prefill");
  await user.click(outline.getByRole("button", { name: /^Sign/ }));
  expect(screen.queryByLabelText("Read from the link")).toBe(null);
});
