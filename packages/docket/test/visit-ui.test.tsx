// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FormRenderer, type SubmitResult } from "../src/ui/renderer";
import { validateFormDefinition } from "../src/validate";
import { formInput } from "./helpers";

const parsed = validateFormDefinition(
  formInput([
    { id: "name", type: "text", label: "Name" },
    { id: "kids", type: "group", label: "Children", minRows: 1, fields: [{ id: "kid", type: "text", label: "Child's name" }] },
  ]),
);
if (!parsed.ok) throw new Error(JSON.stringify(parsed.errors));

let sent: { url: string; body: { version: number; events: unknown[] } }[] = [];
beforeEach(() => {
  sent = [];
  sessionStorage.clear();
  // jsdom has no beacons, so this goes the way it does in browsers that refuse one.
  vi.stubGlobal("fetch", async (url: string, init: { body: string }) => {
    sent.push({ url, body: JSON.parse(init.body) as (typeof sent)[number]["body"] });
    throw new Error("Offline.");
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});
const show = () => {
  const onSubmit = async (): Promise<SubmitResult> => ({ ok: true, title: "Thanks", message: "Received." });
  render(<FormRenderer definition={parsed.definition} order={parsed.order} today="2026-12-11" stamp="1.sig" honeypotName="hp" uploadUrl="/upload" stats={{ url: "/api/f/x/events", version: 3 }} onSubmit={onSubmit as never} />);
};
const events = () => sent.flatMap((s) => s.body.events);

it("reports how far someone gets, never what they say", async () => {
  const user = userEvent.setup();
  show();
  await user.type(screen.getByLabelText(/^Name/), "Ada Secret");
  await user.click(screen.getByLabelText(/^Child's name/));
  act(() => void window.dispatchEvent(new Event("pagehide")));
  act(() => void window.dispatchEvent(new Event("pageshow")));
  await user.click(screen.getByRole("button", { name: "Submit" }));
  await screen.findByText("Received.");
  expect(events().map((e) => (e as string[])[0])).toEqual(expect.arrayContaining(["view", "page", "start", "submit"]));
  expect(sent.every((s) => s.url === "/api/f/x/events" && s.body.version === 3)).toBe(true);
  expect(JSON.stringify(sent)).not.toContain("Secret");
});

it("counts nobody who asks not to be, and works where nothing can be stored", async () => {
  Object.defineProperty(navigator, "globalPrivacyControl", { value: true, configurable: true });
  show();
  expect(sent).toEqual([]);
  cleanup();
  Object.defineProperty(navigator, "globalPrivacyControl", { value: undefined, configurable: true });
  for (const what of ["getItem", "setItem", "removeItem"] as const)
    vi.spyOn(Storage.prototype, what).mockImplementation(() => {
      throw new Error("Refused.");
    });
  show();
  fireEvent.change(screen.getByLabelText(/^Name/), { target: { value: "Ada" } });
  expect(events()).toContainEqual(["start"]);
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  await screen.findByText("Received.");
  expect(events().at(-1)).toMatchObject(["submit", expect.anything()]);
});
