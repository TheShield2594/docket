import { describe, expect, it } from "vitest";
import { heldFields, withoutAnswers } from "../src/engine/redact";
import { checkStructure, type FormDefinition } from "../src/schema";
import { answerColumns, preparePublished } from "../src/server";
import { toE164, withStandardPhones } from "../src/server/phone";
import { form } from "./helpers";

let n = 0;
const prepareForm = (def: FormDefinition) => preparePublished(`frm_${++n}`, 1, def);
const fields: Parameters<typeof form>[0] = [
  { id: "mobile", type: "phone", label: "Mobile", defaultCountry: "GB" },
  { id: "kin", type: "group", label: "Next of kin", fields: [{ id: "tel", type: "phone", label: "Phone", defaultCountry: "US", strict: true }] },
];

describe("phone numbers in their standard form", () => {
  it("uses the form's country unless the number has its own", () => {
    expect(toE164("07700 900123", "GB").e164).toBe("+447700900123");
    expect(toE164("+1 (202) 555-0143", "GB").e164).toBe("+12025550143");
    expect(toE164("07700 900123").e164).toBeNull();
    expect(toE164("12345", "GB").e164).toBeNull();
    expect(toE164("07700 900123", "ZZ").e164).toBeNull();
    // The first is set aside for films, so nobody has it.
    expect([toE164("07700 900123", "GB").real, toE164("07400 123456", "GB").real]).toEqual([false, true]);
  });

  it("goes beside what was typed, in repeating groups too", () => {
    const f = prepareForm(form(fields));
    const typed = { mobile: "07700 900123", kin: [{ _rowId: "r1", tel: "202-555-0143" }] };
    const { data, errors } = withStandardPhones(f, typed);
    expect(errors).toEqual([]);
    expect(data).toEqual({ mobile: "07700 900123", mobile_e164: "+447700900123", kin: [{ _rowId: "r1", tel: "202-555-0143", tel_e164: "+12025550143" }] });
    const { headers, cells } = answerColumns([f.definition], [data]);
    expect(headers).toEqual(["mobile", "mobile_e164", "kin.1.tel", "kin.1.tel_e164"]);
    expect(cells(data)).toEqual(["07700 900123", "+447700900123", "202-555-0143", "+12025550143"]);
    // Taking the answer out takes both.
    expect(withoutAnswers(f, data, new Set(["mobile", "tel"]))).toEqual({ kin: [{ _rowId: "r1" }] });
    expect(heldFields(f, [data])).toContain("mobile");
  });

  it("keeps an odd number as typed, unless the question is strict", () => {
    const { data, errors } = withStandardPhones(prepareForm(form(fields)), { mobile: "12345", kin: [{ _rowId: "r1", tel: "12345" }] });
    expect(data).toEqual({ mobile: "12345", kin: [{ _rowId: "r1", tel: "12345" }] });
    expect(errors).toEqual([expect.objectContaining({ fieldId: "tel", key: "kin[0].tel", rowId: "r1", rowIndex: 0, code: "invalid_phone" })]);
    const anywhere = prepareForm(form([{ id: "p", type: "phone", label: "P", strict: true }]));
    expect(withStandardPhones(anywhere, { p: "202-555-0143" }).errors[0]).toMatchObject({ key: "p", message: expect.stringContaining("starting with +") });
  });

  it("reserves its name, and leaves older forms that used it alone", () => {
    const clash = form([{ id: "tel", type: "phone", label: "T", defaultCountry: "GB" }, { id: "tel_e164", type: "text", label: "Mine" }]);
    expect(checkStructure(clash).map((i) => i.code)).toEqual(["reserved_phone_key"]);
    expect(withStandardPhones(prepareForm(clash), { tel: "07700 900123", tel_e164: "x" }).data).toEqual({ tel: "07700 900123", tel_e164: "x" });
    expect(answerColumns([clash], []).headers).toEqual(["tel", "tel_e164"]);
    expect(withoutAnswers(prepareForm(clash), { tel: "1", tel_e164: "x" }, new Set(["tel"]))).toEqual({ tel_e164: "x" });
  });
});
