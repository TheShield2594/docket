// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Builder, indexIssues, type BuilderProps, type SaveDraftResult } from "../src/ui/builder";
import { contrastRatio, themeContrast } from "../src/ui/builder/contrast";
import { ownerOf } from "../src/ui/builder/Outline";
import { form, householdInput } from "./helpers";
import { formDefinitionSchema } from "../src/schema";

afterEach(cleanup);

const starter = () =>
  form([
    { id: "name", type: "text", label: "Your name", required: true },
    { id: "age", type: "number", label: "Age" },
    { id: "senior", type: "content", body: "You may get extra help.", visibleIf: "age >= 65" },
  ]);

function setup(over: Partial<BuilderProps> = {}) {
  const onSave = vi.fn(async (_d: unknown, _at: string): Promise<SaveDraftResult> => ({ ok: true, draftUpdatedAt: "2026-12-12T11:00:00.000Z", errors: [], warnings: [] }));
  const onSaved = vi.fn();
  const user = userEvent.setup();
  render(<Builder initial={starter()} draftUpdatedAt="2026-12-12T10:00:00.000Z" publishedIds={[]} onSave={onSave} onSaved={onSaved} {...over} />);
  return { user, onSave, onSaved };
}

const outline = () => screen.getByRole("navigation", { name: "Form outline" });
const preview = () => document.querySelector(".bd-preview") as HTMLElement;

describe("Builder", () => {
  it("offers to email a copy only when the platform sends mail", async () => {
    const initial = form([{ id: "mail", type: "email", label: "Your email" }]);
    const off = setup({ initial });
    await off.user.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.queryByLabelText("Email a copy to")).toBe(null);
    cleanup();
    const { user, onSave } = setup({ initial, canEmail: true });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.selectOptions(screen.getByLabelText("Email a copy to"), "mail");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect((onSave.mock.calls[0]![0] as typeof initial).settings.receipt.email).toEqual({ fieldId: "mail" });
  });

  it("keeps a section as a block, and puts blocks in, as one step to undo", async () => {
    const section = starter().pages[0]!.sections[0]!;
    const save = vi.fn(async (_b: { name: string }) => ({ ok: true as const }));
    const { user } = setup({ blocks: { list: [{ id: "b1", name: "About you", description: "Name and age", section }, { id: "b2", name: "Consent", description: "", section }], save } });
    await user.click(within(outline()).getByRole("button", { name: /Section/ }));
    await user.type(screen.getByLabelText("Block's name"), "Mine");
    await user.click(screen.getByRole("button", { name: "Save as a block" }));
    expect(save.mock.calls[0]![0]).toMatchObject({ name: "Mine", section: { id: section.id } });
    expect(screen.getByText(/Kept as “Mine”/)).toBeTruthy();

    await user.type(screen.getByLabelText("Find a block"), "age you");
    expect(screen.queryByRole("button", { name: "Consent" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "About you" }));
    expect(screen.getByText(/Added “About you”.*name is now name_2, age is now age_2/)).toBeTruthy();
    expect(within(preview()).getAllByLabelText("Your name")).toHaveLength(2);
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(within(preview()).getAllByLabelText("Your name")).toHaveLength(1);
  });

  it("sets up several people, and who fills in what", async () => {
    const initial = form([], {}) as ReturnType<typeof starter>;
    initial.pages = ["you", "job", "sign"].map((id) => ({ ...starter().pages[0]!, id: `p_${id}`, title: id, sections: [{ id, fields: [{ ...starter().pages[0]!.sections[0]!.fields[0]!, id: `${id}_name`, label: `${id} name` }] }] })) as typeof initial.pages;
    const { user, onSave } = setup({ initial: formDefinitionSchema.parse(initial) });
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(screen.getByLabelText(/More than one person/));
    expect(screen.getAllByLabelText("What they're called")).toHaveLength(2);
    expect(screen.getAllByRole("button", { name: /^Remove / }).at(-1)).toHaveProperty("disabled", true);
    await user.click(screen.getByRole("button", { name: "Add a person" }));
    for (const [i, name] of ["Applicant", "Employer", "Manager"].entries()) fireEvent.change(screen.getAllByLabelText("What they're called")[i]!, { target: { value: name } });
    const whose = within(screen.getByRole("group", { name: "Who fills in what" }));
    await user.selectOptions(whose.getByLabelText(/^you/), "Applicant");
    await user.selectOptions(whose.getByLabelText(/^job/), "Employer");
    await user.selectOptions(whose.getByLabelText(/^sign/), "Manager");
    await user.click(screen.getAllByLabelText("They can read all the earlier answers")[1]!);
    await user.selectOptions(screen.getAllByLabelText("Once they've sent their part, move it to")[2]!, initial.settings.docket.statuses[1]!);
    await user.click(screen.getByRole("button", { name: "Move Manager earlier" }));
    await user.click(screen.getByRole("button", { name: "Move Manager later" }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const people = () => (onSave.mock.calls.at(-1)![0] as typeof initial).settings.participants;
    expect(people()).toMatchObject([
      { label: "Applicant", sections: ["you"], seesEarlier: false },
      { label: "Employer", sections: ["job"], seesEarlier: false },
      { label: "Manager", sections: ["sign"], seesEarlier: true, moveTo: initial.settings.docket.statuses[1] },
    ]);
    // Taking someone out leaves their sections with someone, and turning it off leaves nothing behind.
    await user.click(screen.getByRole("button", { name: "Remove Manager" }));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(people().flatMap((p) => p.sections).sort()).toEqual(["job", "sign", "you"]);
    await user.click(screen.getByLabelText(/More than one person/));
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(people()).toEqual([]);
  });

  it("takes a logo, what it says, and why it couldn't", async () => {
    const add = vi.fn(async (_f: File) => ({ fileId: "lgo_1", width: 300, height: 80 }));
    const { user, onSave } = setup({ logos: { add, url: (id) => `/logo/${id}` } });
    await user.click(screen.getByRole("tab", { name: "Theme" }));
    add.mockRejectedValueOnce(new Error("That logo is bigger than 512 KB. Choose a smaller one."));
    const file = new File(["x"], "logo.png", { type: "image/png" });
    await user.upload(screen.getByLabelText("Add a logo"), file);
    expect(await screen.findByText(/bigger than 512 KB/)).toBeTruthy();
    await user.upload(screen.getByLabelText("Add a logo"), file);
    fireEvent.change(await screen.findByLabelText("What the logo says"), { target: { value: "Acme Housing" } });
    // As the preview shows it.
    expect(within(preview()).getByRole("img", { name: "Acme Housing" }).getAttribute("src")).toBe("/logo/lgo_1");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    const logo = () => (onSave.mock.calls.at(-1)![0] as ReturnType<typeof starter>).theme.logo;
    expect(logo()).toMatchObject({ fileId: "lgo_1", alt: "Acme Housing" });
    await user.click(screen.getByLabelText("It's only decorative"));
    expect(screen.queryByLabelText("What the logo says")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    expect(logo()).toMatchObject({ alt: "", decorative: true });
  });

  it("builds a block on its own, with nothing about a form", () => {
    setup({ oneSection: true });
    expect(screen.queryByRole("tab", { name: "Settings" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add a page" })).toBeNull();
    expect(screen.getByRole("button", { name: "Save block" })).toBeTruthy();
  });

  it("shows an outline, the form's details and a live preview", () => {
    setup();
    expect(within(outline()).getByRole("button", { name: /Your name/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "Test form", level: 2 })).toBeTruthy();
    expect(within(preview()).getByLabelText("Your name")).toBeTruthy();
    expect(screen.getByText("No problems")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty("disabled", true);
  });

  it("edits a question, updates the preview, and undoes and redoes", async () => {
    const { user } = setup();
    await user.click(within(outline()).getByRole("button", { name: /Your name/ }));
    const label = screen.getByLabelText("Question");
    await user.clear(label);
    await user.type(label, "Full name");
    expect(within(preview()).getByLabelText("Full name")).toBeTruthy();
    expect(screen.getByText("Unsaved changes")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(within(preview()).queryByLabelText("Full name")).toBe(null);
    await user.click(screen.getByRole("button", { name: "Redo" }));
    expect(within(preview()).getByLabelText("Full name")).toBeTruthy();

    // Keyboard shortcuts work outside text boxes.
    (document.activeElement as HTMLElement).blur();
    fireEvent.keyDown(window, { key: "z", ctrlKey: true });
    expect(within(preview()).queryByLabelText("Full name")).toBe(null);
    fireEvent.keyDown(window, { key: "z", ctrlKey: true, shiftKey: true });
    expect(within(preview()).getByLabelText("Full name")).toBeTruthy();
  });

  it("adds, duplicates, moves and removes questions", async () => {
    const { user } = setup();
    await user.click(within(outline()).getByRole("button", { name: /^Section/ }));
    await user.selectOptions(screen.getByLabelText("Add a question to this section"), "single_choice");
    await user.click(screen.getByRole("button", { name: "Add" }));
    expect(screen.getByText("Choose one", { selector: ".bd-kicker" })).toBeTruthy();
    expect(within(preview()).getByText("Option 1")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Add option" }));
    await user.type(screen.getByLabelText("Option 3 text"), "!");
    expect(within(preview()).getByText("Option 3!")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Remove option 1" }));
    await user.click(screen.getByRole("button", { name: "Move option 1 down" }));
    expect(within(preview()).queryByText("Option 1")).toBe(null);

    await user.click(screen.getByRole("button", { name: "Duplicate" }));
    expect(screen.getByLabelText("Stored as (ID)")).toHaveProperty("value", "question_copy");
    await user.click(screen.getByRole("button", { name: "Move up" }));
    const nodes = outline().querySelectorAll("li[draggable=true] > .bd-node");
    expect(nodes).toHaveLength(5);
    expect(nodes[3]!.getAttribute("aria-current")).toBe("true");
    await user.click(screen.getByRole("button", { name: "Remove" }));
    expect(screen.getByText("Section", { selector: ".bd-kicker" })).toBeTruthy();
  });

  it("renames IDs until they're published, and reports bad ones", async () => {
    const { user } = setup({ publishedIds: ["age"] });
    await user.click(within(outline()).getByRole("button", { name: /Your name/ }));
    const idBox = screen.getByLabelText("Stored as (ID)");
    await user.clear(idBox);
    await user.type(idBox, "Bad ID{Enter}");
    expect(screen.getAllByText(/lowercase letters/).length).toBeGreaterThan(0);
    await user.clear(idBox);
    await user.type(idBox, "full_name{Enter}");
    expect(screen.getByLabelText("Stored as (ID)")).toHaveProperty("value", "full_name");

    await user.click(within(outline()).getByRole("button", { name: /Age/ }));
    expect(screen.getByLabelText("Stored as (ID)")).toHaveProperty("readOnly", true);
    expect(screen.getByText(/published version uses it, so it can't change/)).toBeTruthy();
  });

  it("points problems at the right question and keeps the last good preview", async () => {
    const { user } = setup();
    await user.click(within(outline()).getByRole("button", { name: /Age/ }));
    await user.type(screen.getByLabelText("Show only if"), "nope >");
    expect(screen.getByText(/to fix before publishing/)).toBeTruthy();
    expect(within(outline()).getByText(/problem/)).toBeTruthy();
    expect(screen.getByText("The preview shows the last version without problems.")).toBeTruthy();
    expect(screen.getByLabelText("Show only if").getAttribute("aria-invalid")).toBe("true");
  });

  it("saves with Ctrl+S, passing the loaded timestamp, and reports refusals", async () => {
    const results: SaveDraftResult[] = [
      { ok: true, draftUpdatedAt: "2026-12-12T11:00:00.000Z", errors: [{ path: [], code: "x", message: "m" }], warnings: [] },
      { ok: false, message: "Someone else changed this form since you opened it." },
    ];
    const onSave = vi.fn(async (_d: unknown, _at: string) => results.shift()!);
    const { user, onSaved } = setup({ onSave });
    await user.click(within(outline()).getByRole("button", { name: /Your name/ }));
    await user.type(screen.getByLabelText("Help text"), "As on your ID");
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await screen.findByText(/Saved. 1 problem needs fixing/);
    expect(onSave.mock.calls[0]![1]).toBe("2026-12-12T10:00:00.000Z");
    expect(onSaved).toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Save draft" })).toHaveProperty("disabled", true);

    await user.type(screen.getByLabelText("Help text"), ".");
    await user.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(/Someone else changed/);
    expect(onSave.mock.calls[1]![1]).toBe("2026-12-12T11:00:00.000Z");

    const failing = vi.fn(async () => Promise.reject(new Error("offline")));
    cleanup();
    const second = setup({ onSave: failing });
    await second.user.click(within(outline()).getByRole("button", { name: /Your name/ }));
    await second.user.type(screen.getByLabelText("Help text"), "x");
    await second.user.click(screen.getByRole("button", { name: "Save draft" }));
    await screen.findByText(/couldn't be saved/);
  });

  it("runs the logic tester against the preview's answers", async () => {
    const { user } = setup();
    await user.type(within(preview()).getByLabelText("Age (optional)"), "70");
    expect(within(preview()).getByText("You may get extra help.")).toBeTruthy();
    await user.click(screen.getByRole("tab", { name: "Logic tester" }));
    const table = screen.getByRole("table", { name: "Questions with these answers" });
    const row = within(table).getByRole("row", { name: /age/ });
    expect(row.textContent).toContain("70");
    expect(screen.getByText("name", { selector: ".bd-problem .bd-mono" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Clear the answers" }));
    expect(within(table).getByRole("row", { name: /age/ }).textContent).toContain("—");
    fireEvent.change(screen.getByLabelText("Pretend today is"), { target: { value: "2030-01-01" } });
    expect(screen.getByLabelText("Pretend today is")).toHaveProperty("value", "2030-01-01");
  });

  it("submits the preview without sending anything", async () => {
    const { user } = setup();
    await user.type(within(preview()).getByLabelText("Your name"), "Ada");
    await user.click(within(preview()).getByRole("button", { name: "Submit" }));
    expect(within(preview()).getByText(/Preview: nothing was sent or saved/)).toBeTruthy();
  });

  it("edits settings, theme (with a contrast check) and JSON", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    await user.click(screen.getByLabelText("Offer a printable copy of the answers"));
    const stages = screen.getByLabelText("Stages");
    await user.clear(stages);
    await user.type(stages, "new, checking, ");
    expect(stages).toHaveProperty("value", "new, checking, ");
    await user.selectOptions(screen.getByLabelText("Browser check"), "altcha");
    await user.type(screen.getByLabelText("Delete responses after (days)"), "90");

    await user.click(screen.getByRole("tab", { name: "Theme" }));
    expect(screen.getByText("Every colour pair is easy to read (WCAG 2.2 AA).")).toBeTruthy();
    const text = screen.getByLabelText("Text");
    await user.clear(text);
    await user.type(text, "#DDDDDD");
    expect(screen.getByText(/too faint to read easily/)).toBeTruthy();
    expect(preview().style.getPropertyValue("--dk-text")).toBe("#DDDDDD");
    await user.click(screen.getByRole("button", { name: "Reset to the default theme" }));
    expect(screen.getByLabelText("Text")).toHaveProperty("value", "#1B1F1D");

    await user.click(screen.getByRole("tab", { name: "JSON" }));
    const json = screen.getByLabelText("Form definition") as HTMLTextAreaElement;
    const parsed = JSON.parse(json.value);
    expect(parsed.settings).toMatchObject({ receipt: { enabled: true }, docket: { statuses: ["new", "checking"] }, spam: { captcha: "altcha" }, retention: { deleteAfterDays: 90 } });
    fireEvent.change(json, { target: { value: "{" } });
    await user.click(screen.getByRole("button", { name: "Apply JSON" }));
    expect(screen.getByRole("alert").textContent).toMatch(/isn't valid JSON/);
    fireEvent.change(json, { target: { value: JSON.stringify({ ...parsed, title: 5 }) } });
    await user.click(screen.getByRole("button", { name: "Apply JSON" }));
    expect(screen.getByRole("alert").textContent).toMatch(/title/);
    fireEvent.change(json, { target: { value: JSON.stringify({ ...parsed, title: "Renamed by JSON" }) } });
    await user.click(screen.getByRole("button", { name: "Apply JSON" }));
    expect(within(preview()).getByRole("heading", { name: "Renamed by JSON" })).toBeTruthy();
  });

  it("navigates tabs with the arrow keys", async () => {
    const { user } = setup();
    screen.getByRole("tab", { name: "Questions" }).focus();
    await user.keyboard("{ArrowLeft}");
    expect(screen.getByRole("tab", { name: "JSON" }).getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowRight}");
    expect(screen.getByRole("tab", { name: "Questions" }).getAttribute("aria-selected")).toBe("true");
  });

  it("manages pages and sections", async () => {
    const { user } = setup();
    await user.click(within(outline()).getByRole("button", { name: /Test form/ }));
    await user.click(screen.getByRole("button", { name: "Add a page" }));
    expect(screen.getByText("Page 2 of 2")).toBeTruthy();
    await user.type(screen.getByLabelText("Page title"), " extra");
    await user.click(screen.getByRole("button", { name: "Add a section" }));
    await user.type(screen.getByLabelText("Section heading"), "!");
    await user.click(screen.getByRole("button", { name: "Move up" }));
    await user.click(screen.getByRole("button", { name: "Remove section" }));
    await user.click(within(outline()).getByRole("button", { name: /Page 2/ }));
    await user.click(screen.getByRole("button", { name: "Move up" }));
    expect(within(outline()).getAllByRole("button", { name: /^Page/ })[0]!.textContent).toContain("Page 1: Page 2 extra");
    await user.click(screen.getByRole("button", { name: "Add a page after" }));
    await user.click(screen.getByRole("button", { name: "Remove page" }));
    expect(screen.getByRole("heading", { name: "Test form", level: 2 })).toBeTruthy();
  });

  it("drags a question to another place", () => {
    setup();
    const nav = outline();
    const items = nav.querySelectorAll("li[draggable=true]");
    const store = new Map<string, string>();
    const dataTransfer = { setData: (k: string, v: string) => store.set(k, v), getData: (k: string) => store.get(k) ?? "", get types() { return [...store.keys()]; }, dropEffect: "", effectAllowed: "" };
    fireEvent.dragStart(items[0]!, { dataTransfer });
    fireEvent.dragOver(items[2]!, { dataTransfer });
    expect(items[2]!.className).toContain("bd-drop");
    fireEvent.dragLeave(items[2]!, { dataTransfer });
    fireEvent.drop(nav.querySelector(".bd-dropzone")!, { dataTransfer });
    const names = Array.from(nav.querySelectorAll("li[draggable=true] .bd-node__text")).map((n) => n.textContent);
    expect(names).toEqual(["Age", "You may get extra help.", "Your name"]);
  });

  it("edits type-specific properties for every type", async () => {
    const { user } = setup();
    for (const type of ["text", "long_text", "number", "email", "phone", "date", "multi_choice", "dropdown", "checkbox", "file", "calculated", "content", "group"]) {
      await user.click(within(outline()).getByRole("button", { name: /^Section/ }));
      await user.selectOptions(screen.getByLabelText("Add a question to this section"), type);
      await user.click(screen.getByRole("button", { name: "Add" }));
    }
    await user.click(within(outline()).getAllByRole("button", { name: /Calculated value/ })[0]!);
    await user.selectOptions(screen.getByLabelText("Show as"), "currency");
    expect(within(outline()).getByText("1 problem")).toBeTruthy();
    await user.type(screen.getByLabelText("Currency"), "USD");
    await user.click(within(outline()).getAllByRole("button", { name: /Repeating group/ })[0]!);
    await user.selectOptions(screen.getByLabelText("Add a question to this group"), "email");
    await user.click(screen.getAllByRole("button", { name: "Add" })[0]!);
    expect(screen.getByText("Email in a repeating group")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Add a check" }));
    await user.type(screen.getByLabelText("Message for check 1"), "!");
    await user.click(screen.getByRole("button", { name: "Remove check 1" }));
    await user.selectOptions(screen.getByLabelText("Type"), "phone");
    expect(screen.getByText("Phone in a repeating group")).toBeTruthy();
    expect(screen.getByText("No problems")).toBeTruthy();
  }, 30_000);
});

/** Changes every control in the edit pane once, so each property's editor is exercised. */
function touchEveryControl() {
  const panel = document.querySelector(".bd-pane .bd-tabpanel") as HTMLElement;
  for (const el of Array.from(panel.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>("input, select, textarea"))) {
    if ((!(el instanceof HTMLSelectElement) && el.readOnly) || el.disabled || el.id === "bd-json") continue;
    if (el instanceof HTMLInputElement && el.type === "checkbox") {
      fireEvent.click(el);
      fireEvent.click(el);
    } else if (el instanceof HTMLInputElement && el.type === "number") {
      fireEvent.change(el, { target: { value: "3" } });
      fireEvent.change(el, { target: { value: "" } });
    } else if (el instanceof HTMLInputElement && el.type === "color") {
      fireEvent.change(el, { target: { value: "#123456" } });
    } else if (el instanceof HTMLSelectElement) {
      if (el.closest(".bd-add")) continue;
      const last = el.options[el.options.length - 1]!.value;
      if (el.parentElement?.querySelector("label")?.textContent === "Type") continue;
      fireEvent.change(el, { target: { value: last } });
    } else {
      fireEvent.change(el, { target: { value: "x" } });
      fireEvent.change(el, { target: { value: "" } });
    }
  }
}

describe("Builder: every property editor", () => {
  it("settings, theme and each question type accept changes", async () => {
    const { user } = setup();
    await user.click(screen.getByRole("tab", { name: "Settings" }));
    touchEveryControl();
    await user.click(screen.getByRole("tab", { name: "Theme" }));
    touchEveryControl();
    const hex = screen.getByLabelText("Text");
    fireEvent.change(hex, { target: { value: "#12" } });
    expect(hex).toHaveProperty("value", "#12");
    await user.click(screen.getByRole("tab", { name: "Questions" }));
    for (const type of ["text", "long_text", "number", "email", "phone", "date", "multi_choice", "dropdown", "checkbox", "file", "calculated", "content", "group"]) {
      await user.click(within(outline()).getByRole("button", { name: /^Section/ }));
      touchEveryControl();
      await user.selectOptions(screen.getByLabelText("Add a question to this section"), type);
      await user.click(screen.getByRole("button", { name: "Add" }));
      touchEveryControl();
    }
    await user.click(within(outline()).getByRole("button", { name: /^Page 1/ }));
    touchEveryControl();
    await user.click(within(outline()).getByRole("button", { name: /Test form|^x/ }));
    touchEveryControl();
    // Selecting something that's then removed by undo shows a hint.
    await user.click(screen.getByRole("button", { name: "Add a page" }));
    await user.click(screen.getByRole("button", { name: "Undo" }));
    expect(screen.getByText(/no longer exists/)).toBeTruthy();
  }, 30_000);
});

describe("builder helpers", () => {
  it("map problems to what they're about", () => {
    const d = formDefinitionSchema.parse(householdInput());
    expect(ownerOf(d, ["title"])).toEqual({ id: "form", depth: 0 });
    expect(ownerOf(d, ["pages", 9])).toEqual({ id: "form", depth: 0 });
    expect(ownerOf(d, ["pages", 0, "title"])).toMatchObject({ depth: 2 });
    expect(ownerOf(d, ["pages", 0, "sections", 0, "title"])).toMatchObject({ depth: 4 });
    expect(ownerOf(d, ["pages", 0, "sections", 9])).toMatchObject({ depth: 2 });
    expect(ownerOf(d, ["pages", 0, "sections", 0, "fields", 0, "label"])).toEqual({ id: "first_name", depth: 6 });
    expect(ownerOf(d, ["pages", 0, "sections", 0, "fields", 99])).toMatchObject({ depth: 4 });
    const groupAt = d.pages[1]!.sections[0]!.fields.findIndex((f) => f.type === "group");
    expect(ownerOf(d, ["pages", 1, "sections", 0, "fields", groupAt, "fields", 0, "label"])).toMatchObject({ depth: 8 });
    expect(ownerOf(d, ["pages", 1, "sections", 0, "fields", groupAt, "fields", 99])).toMatchObject({ depth: 6 });
    const { index, counts } = indexIssues(d, [
      { path: ["title"], code: "a", message: "A" },
      { path: ["pages", 0, "sections", 0, "fields", 0, "label"], code: "b", message: "B", severity: "warning" },
    ]);
    expect(index.get("form")?.get("title")).toHaveLength(1);
    expect(index.get("first_name")?.get("label")).toHaveLength(1);
    expect(counts.get("first_name")).toBeUndefined();
  });

  it("measure contrast like WCAG does", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBe(21);
    expect(contrastRatio("#FFFFFF", "#FFFFFF")).toBe(1);
    expect(contrastRatio("#767676", "#FFFFFF")).toBeCloseTo(4.54, 1);
    const checks = themeContrast({ primary: "#2F5D50", background: "#FFFFFF", surface: "#F6F7F5", text: "#1B1F1D", muted: "#5B635F", error: "#B3261E" });
    expect(checks.every((c) => c.ok)).toBe(true);
  });
});

void act;
