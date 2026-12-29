// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluateForm } from "../src/engine";
import { builderOps as ops } from "../src/ui/builder";
import { Builder } from "../src/ui/builder";
import { AnswerList, FormRenderer, type SubmitResult } from "../src/ui/renderer";
import { validateFormDefinition } from "../src/validate";
import { form, formInput } from "./helpers";

afterEach(cleanup);
type Fields = Parameters<typeof formInput>[0];

function show(fields: Fields, initialAnswers = {}) {
  const r = validateFormDefinition(formInput(fields));
  if (!r.ok) throw new Error(JSON.stringify(r.errors));
  const onSubmit = vi.fn(async (_s: { answers: Record<string, unknown> }): Promise<SubmitResult> => ({ ok: true, title: "Thanks", message: "Got it." }));
  const user = userEvent.setup();
  render(<FormRenderer definition={r.definition} order={r.order} today="2026-12-12" stamp="" honeypotName="h" uploadUrl="" onSubmit={onSubmit} initialAnswers={initialAnswers} />);
  const submit = async () => {
    await user.click(screen.getByRole("button", { name: "Submit" }));
    return onSubmit.mock.calls[0]?.[0].answers;
  };
  return { user, submit, prepared: r };
}
const options = [
  { value: "a", label: "Apples" },
  { value: "b", label: "Bread" },
  { value: "c", label: "Cheese" },
];

describe("answering", () => {
  it("a rating, with what its ends mean", async () => {
    const { user, submit } = show([{ id: "x", type: "rating", label: "Recommend us?", min: 0, max: 10, lowLabel: "Never", highLabel: "Always" }]);
    expect(screen.getAllByRole("radio")).toHaveLength(11);
    await user.click(screen.getByRole("radio", { name: "10, Always" }));
    await user.click(screen.getByRole("radio", { name: "0, Never" }));
    expect(await submit()).toEqual({ x: 0 });
  });
  it("a rating in stars", async () => {
    const { user, submit } = show([{ id: "x", type: "rating", label: "Stars", look: "stars" }]);
    await user.click(screen.getByRole("radio", { name: "4 of 5 stars" }));
    expect(document.querySelectorAll(".dk-score--on")).toHaveLength(4);
    expect(await submit()).toEqual({ x: 4 });
  });
  it("a ranking, by keyboard, keeping the focus somewhere useful", async () => {
    const { user, submit } = show([{ id: "x", type: "ranking", label: "Order", options }]);
    await user.click(screen.getByRole("button", { name: "Cheese" }));
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Apples"));
    await user.keyboard("{Enter}");
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Bread"));
    await user.keyboard("{Enter}");
    // Nothing's left to pick, so it's on the last one's buttons.
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Move Bread up" })));
    await user.keyboard("{Enter}");
    expect(screen.getByText("Bread is number 2.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Move Cheese down" }));
    await user.click(screen.getByRole("button", { name: "Take Apples out of the order" }));
    expect(screen.getByText("Apples taken out of the order.")).toBeTruthy();
    expect(await submit()).toBe(undefined);
    expect(screen.getByRole("link", { name: /Put all 3 in order. There are 2 so far/ })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Apples" }));
    expect(await submit()).toEqual({ x: ["b", "c", "a"] });
  });
  it("an address, in parts", async () => {
    const { user, submit } = show([{ id: "x", type: "address", label: "Home", askCountry: true, autofill: true }]);
    expect(screen.getByLabelText("Address line 1").getAttribute("autocomplete")).toBe("address-line1");
    await user.type(screen.getByLabelText("Address line 1"), "1 High St");
    await user.type(screen.getByLabelText("Town or city"), "Leeds");
    await user.type(screen.getByLabelText(/Postcode/), "L");
    await user.clear(screen.getByLabelText(/Postcode/));
    await user.type(screen.getByLabelText("Country"), "UK");
    expect(await submit()).toEqual({ x: { line1: "1 High St", city: "Leeds", country: "UK" } });
  });
  it("a cleared address is no answer", async () => {
    const { user, submit } = show([{ id: "x", type: "address", label: "Home" }]);
    expect(screen.queryByLabelText("Country")).toBe(null);
    await user.type(screen.getByLabelText("Address line 1"), "1");
    await user.clear(screen.getByLabelText("Address line 1"));
    expect(await submit()).toEqual({});
  });
  it("a time", async () => {
    const { submit } = show([{ id: "x", type: "time", label: "When" }]);
    fireEvent.change(screen.getByLabelText(/When/), { target: { value: "14:30" } });
    expect(await submit()).toEqual({ x: "14:30" });
  });
  it("a signature, typed and drawn", async () => {
    const { user, submit } = show([{ id: "x", type: "signature", label: "Sign" }]);
    const pad = screen.getByRole("img", { name: /empty/ });
    pad.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 100 }) as DOMRect;
    const at = (clientX: number, clientY: number) => ({ clientX, clientY, pointerId: 1, button: 0 });
    fireEvent.pointerDown(pad, at(10, 10));
    fireEvent.pointerMove(pad, at(10.5, 10));
    fireEvent.pointerMove(pad, at(50, 20));
    // Another finger, and past the edge.
    fireEvent.pointerMove(pad, { ...at(5, 5), pointerId: 2 });
    fireEvent.pointerUp(pad, { ...at(5, 5), pointerId: 2 });
    fireEvent.pointerMove(pad, at(900, -5));
    fireEvent.pointerUp(pad, at(900, -5));
    fireEvent.pointerMove(pad, at(1, 1));
    expect(await submit()).toBe(undefined);
    await user.type(screen.getByLabelText("Type your full name to sign"), "Ada");
    expect(await submit()).toEqual({ x: { name: "Ada", drawing: "M20 20L20 20L100 40L600 0" } });
  });
  it("a signature can be cleared, or only typed", async () => {
    const { user, submit } = show([{ id: "x", type: "signature", label: "Sign" }, { id: "y", type: "signature", label: "Witness", typedOnly: true }], { x: { name: "Ada", drawing: "M1 1L2 2" } });
    expect(screen.getAllByRole("img")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Clear the drawing" }));
    expect(await submit()).toEqual({ x: { name: "Ada" } });
  });
  it("shows nothing of a hidden field, but sends it", async () => {
    const { submit } = show([{ id: "src", type: "hidden", label: "Campaign" }, { id: "t", type: "text", label: "Name" }], { src: "ad" });
    expect(document.body.textContent).not.toMatch(/Campaign|ad\b/);
    expect(await submit()).toEqual({ src: "ad" });
  });
  it("never reads an earlier answer as HTML", async () => {
    const { user } = show([{ id: "n", type: "text", label: "Name" }, { id: "c", type: "content", body: "Hello {{ n }}" }]);
    await user.type(screen.getByLabelText(/Name/), "<img src=x onerror=alert(1)>");
    expect(screen.getByText("Hello <img src=x onerror=alert(1)>")).toBeTruthy();
    expect(document.querySelector("img")).toBe(null);
  });
});

describe("the team's list of answers", () => {
  it("adds hidden fields and draws signatures", () => {
    const { prepared } = show([{ id: "src", type: "hidden", label: "Campaign" }, { id: "s", type: "signature", label: "Sign" }]);
    cleanup();
    const state = evaluateForm(prepared, { src: "ad", s: { name: "Ada", drawing: "M1 1L2 2" } }, { today: "2026-12-12" });
    render(<AnswerList prepared={prepared} state={state} team={{ prefilled: [] }} />);
    expect(screen.getByRole("heading", { name: "Not shown to the respondent" })).toBeTruthy();
    expect(screen.getByRole("img", { name: "Drawn signature" }).querySelector("path")!.getAttribute("d")).toBe("M1 1L2 2");
    cleanup();
    render(<AnswerList prepared={prepared} state={state} />);
    expect(screen.queryByText("Campaign")).toBe(null);
  });
});

describe("building", () => {
  const start = () => form([{ id: "x", type: "text", label: "X", required: true, visibleIf: "true" }, { id: "g", type: "group", label: "G", fields: [{ id: "c", type: "text", label: "C" }] }]);
  it("adds every type ready to publish, and turns a question into any of them", () => {
    for (const type of ["time", "rating", "ranking", "address", "signature", "hidden"] as const) {
      expect(validateFormDefinition(ops.addField(start(), "s1", type).def).ok).toBe(true);
      expect(validateFormDefinition(ops.changeFieldType(start(), "x", type)).ok).toBe(true);
    }
    expect(ops.findField(ops.changeFieldType(start(), "x", "hidden"), "x")).toEqual({ id: "x", type: "hidden", label: "X" });
  });
  it("keeps hidden fields out of repeating groups", () => {
    expect(() => ops.addField(start(), "s1", "hidden", { groupId: "g" })).toThrow(/can't go in a repeating group/);
    expect(() => ops.changeFieldType(start(), "c", "hidden")).toThrow(/can't go in a repeating group/);
  });
  it("has settings for each type, and for other websites", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn(async (_d: unknown, _at: string) => ({ ok: true as const, draftUpdatedAt: "x", errors: [], warnings: [] }));
    render(<Builder initial={start()} draftUpdatedAt="y" publishedIds={[]} onSave={onSave} onSaved={() => {}} />);
    await user.click(within(screen.getByRole("navigation", { name: "Form outline" })).getByRole("button", { name: /^X/ }));
    const type = () => screen.getByLabelText("Type");
    for (const [value, label] of [["time", "Earliest"], ["rating", "Highest score"], ["ranking", "Option 1 text"], ["address", "Ask for the country"], ["signature", "Typed name only"]] as const) {
      await user.selectOptions(type(), value);
      expect(screen.getByLabelText(label)).toBeTruthy();
    }
    await user.selectOptions(type(), "hidden");
    expect(screen.queryByLabelText("Show only if")).toBe(null);
    await user.type(screen.getByLabelText("Read from the link"), "utm_source");
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(screen.getByLabelText("Let other websites show this form in their pages"));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const saved = onSave.mock.calls[0]![0] as ReturnType<typeof start>;
    expect(saved.settings.embed).toEqual({ enabled: true });
    expect(ops.findField(saved, "x")).toEqual({ id: "x", type: "hidden", label: "X", prefill: { param: "utm_source" } });
  });
});
