import { AccessDenied, createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { eq } from "drizzle-orm";
import { afterAll, describe, expect, it } from "vitest";
import type { FormDefinitionInput, ResponseData } from "../src/schema";
import { answerColumns, cellText, createFormService, createInboxService, createResponseService, csvField, exportFilename, findPublishedForm, InboxError, tables, toCsv } from "../src/server";
import { form, formInput } from "./helpers";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe("CSV helpers", () => {
  it("writes answers as cells", () => {
    expect(cellText(undefined)).toBe("");
    expect(cellText(null)).toBe("");
    expect(cellText(true)).toBe("true");
    expect(cellText(1200.5)).toBe("1200.5");
    expect(cellText(["a", "b"])).toBe("a; b");
    expect(cellText([{ fileId: "f", name: "slip.pdf", size: 1, mimeType: "application/pdf" }])).toBe("slip.pdf");
  });

  it("quotes what needs quoting and defuses spreadsheet formulas", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField('say "hi", ok')).toBe('"say ""hi"", ok"');
    expect(csvField("two\nlines")).toBe('"two\nlines"');
    expect(csvField(" padded")).toBe('" padded"');
    expect(csvField("=HYPERLINK(\"x\")")).toBe("\"'=HYPERLINK(\"\"x\"\")\"");
    expect(csvField("+1 call me")).toBe("'+1 call me");
    expect(csvField("@sum")).toBe("'@sum");
    expect(csvField("-5")).toBe("-5");
    expect(csvField("-2.5")).toBe("-2.5");
    expect(toCsv([["a", "b"], ["1", "x,y"]])).toBe('﻿a,b\r\n1,"x,y"\r\n');
  });

  it("names files after the form and the day", () => {
    expect(exportFilename("benefits", "csv", new Date("2026-12-12T23:00:00Z"))).toBe("benefits-responses-2026-12-12.csv");
  });

  it("makes columns from field IDs across versions, with numbered columns for group rows", () => {
    const v2 = form([
      { id: "intro", type: "content", body: "Hi" },
      { id: "name", type: "text", label: "Name" },
      { id: "pet", type: "single_choice", label: "Pet", options: [{ value: "cat", label: "Cat" }], allowOther: true },
      {
        id: "kids",
        type: "group",
        label: "Kids",
        fields: [
          { id: "kid_name", type: "text", label: "Name" },
          { id: "toy", type: "multi_choice", label: "Toy", options: [{ value: "ball", label: "Ball" }], allowOther: true },
        ],
      },
    ]);
    const v1 = form([
      { id: "name", type: "text", label: "Full name" },
      { id: "old_q", type: "number", label: "Gone now" },
      { id: "kids", type: "group", label: "Kids", fields: [{ id: "kid_age", type: "number", label: "Age" }] },
    ]);
    const data = [
      { name: "Ada", pet: "_other", pet_other: "Hedgehog", kids: [{ _rowId: "r1", kid_name: "Sam", toy: ["ball", "_other"], toy_other: "kite" }, { _rowId: "r2", kid_name: "Jo" }] },
      { name: "Bo", old_q: 3, kids: [{ _rowId: "r3", kid_age: 4 }] },
      { name: "Cy", kids: "broken" },
    ] as unknown as ResponseData[];
    const cols = answerColumns([v2, v1], data);
    expect(cols.headers).toEqual([
      "name",
      "pet",
      "pet_other",
      "kids.1.kid_name",
      "kids.1.toy",
      "kids.1.toy_other",
      "kids.1.kid_age",
      "kids.2.kid_name",
      "kids.2.toy",
      "kids.2.toy_other",
      "kids.2.kid_age",
      "old_q",
    ]);
    expect(cols.cells(data[0]!)).toEqual(["Ada", "_other", "Hedgehog", "Sam", "ball; _other", "kite", "", "Jo", "", "", "", ""]);
    expect(cols.cells(data[1]!)).toEqual(["Bo", "", "", "", "", "", "4", "", "", "", "", "3"]);
    expect(cols.cells(data[2]!).every((c, i) => (i === 0 ? c === "Cy" : c === ""))).toBe(true);
  });

  it("still lists a group's columns when only an older version had the group", () => {
    const v2 = form([{ id: "name", type: "text", label: "Name" }]);
    const v1 = form([{ id: "pets", type: "group", label: "Pets", fields: [{ id: "pet_name", type: "text", label: "Name" }] }]);
    expect(answerColumns([v2, v1], [{ pets: [{ _rowId: "r", pet_name: "Rex" }] }]).headers).toEqual(["name", "pets.1.pet_name"]);
  });
});

describe.skipIf(!h)("exporting responses", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const editor = as("usr_dev_james");
  const viewer = as("usr_dev_lena");
  const formsSvc = createFormService({ db: h.db, auth });
  const responses = createResponseService({ db: h.db, billing: createMemoryBilling() });
  const inbox = createInboxService({ db: h.db, auth });

  async function setup() {
    const f = await formsSvc.create(editor, { title: "Export me", slug: "export-me" });
    const fields = [
      { id: "name", type: "text", label: "Name", required: true },
      { id: "note", type: "text", label: "Note" },
    ] as Parameters<typeof formInput>[0];
    await formsSvc.saveDraft(editor, f.id, formInput(fields, { title: "Export me" } as Partial<FormDefinitionInput>), f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, f.id, await formsSvc.previewPublish(editor, f.id));
    const published = (await findPublishedForm(h.db, "export-me"))!;
    const a = await responses.submit(published, { answers: { name: "Ada", note: "=1+1" }, today: "2026-12-12" });
    const b = await responses.submit(published, { answers: { name: "Bo, Jr." }, today: "2026-12-12" });
    if (!a.ok || !b.ok) throw new Error();
    await inbox.decide(editor, b.id, "approved", null);
    await inbox.assign(editor, b.id, "usr_dev_lena");
    return { formId: f.id, a, b };
  }

  it("exports CSV and JSON, records who exported, and honours filters", async () => {
    const { formId, a, b } = await setup();
    const csv = await inbox.exportResponses(editor, formId, "csv");
    expect(csv.filename).toMatch(/^export-me-responses-\d{4}-\d{2}-\d{2}\.csv$/);
    expect(csv.contentType).toBe("text/csv; charset=utf-8");
    expect(csv.count).toBe(2);
    const lines = csv.body.replace(/^﻿/, "").trimEnd().split("\r\n");
    expect(lines[0]).toBe("reference,response_id,submitted_at,form_version,revision,status,outcome,outcome_reason,closed_at,assignee,over_limit,redacted_fields,participants,name,note");
    expect(lines[1]).toContain(`${a.reference},${a.id},`);
    expect(lines[1]!.endsWith(",new,,,,,false,,,Ada,'=1+1")).toBe(true);
    expect(lines[2]!.endsWith(',new,approved,,,Lena Park,false,,,"Bo, Jr.",')).toBe(true);

    const json = await inbox.exportResponses(editor, formId, "json", { group: "decided" });
    const parsed = JSON.parse(json.body);
    expect(parsed).toMatchObject({ format: "docket.responses", formatVersion: 1, form: { id: formId, title: "Export me" } });
    expect(parsed.responses.map((r: { id: string }) => r.id)).toEqual([b.id]);
    expect(parsed.responses[0]).toMatchObject({ outcome: "approved", data: { name: "Bo, Jr." } });

    const logged = await h.db.select().from(tables.responseActivity).where(eq(tables.responseActivity.type, "exported"));
    expect(logged.map((l) => [l.responseId, l.actorId, l.detail])).toEqual(
      expect.arrayContaining([
        [a.id, "usr_dev_james", { format: "csv" }],
        [b.id, "usr_dev_james", { format: "csv" }],
        [b.id, "usr_dev_james", { format: "json" }],
      ]),
    );
    expect(logged).toHaveLength(3);
  });

  it("is for editors, in the form's own workspace", async () => {
    await expect(inbox.exportResponses(viewer, "frm_x", "csv")).rejects.toBeInstanceOf(AccessDenied);
    await expect(inbox.exportResponses(editor, "frm_missing", "csv")).rejects.toBeInstanceOf(InboxError);
  });
});
