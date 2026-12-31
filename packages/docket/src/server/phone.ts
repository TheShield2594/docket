/**
 * The standard form of phone numbers, for tools that text or call them. It's worked out here
 * and never in the browser: what it takes to know every country's numbers is about 80 KB.
 */
import { parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";
import type { AnswerError } from "../engine/check";
import type { PreparedForm } from "../engine/evaluate";
import type { PhoneField } from "../schema/fields";
import { e164Key } from "../schema/ids";
import type { ResponseData, Row } from "../schema/response";

/**
 * Such as `+447700900123`, or null if it's not as long as numbers are there. `real` is whether
 * it's in a range that's in use. That isn't asked of every number: new ranges open all the time.
 */
export function toE164(typed: string, defaultCountry?: string): { e164: string | null; real: boolean } {
  const n = parsePhoneNumberFromString(typed, defaultCountry as CountryCode | undefined);
  return { e164: n?.isPossible() ? n.number : null, real: n?.isValid() ?? false };
}

/**
 * The answers with `<id>_e164` beside each phone number that has one. What was typed stays as it
 * is. A question set to be strict gets an error for a number that isn't real.
 */
export function withStandardPhones({ index }: PreparedForm, data: ResponseData): { data: ResponseData; errors: AnswerError[] } {
  const phones = [...index.fields.values()].filter((e) => e.field.type === "phone");
  if (!phones.length) return { data, errors: [] };
  const out = structuredClone(data);
  const errors: AnswerError[] = [];
  for (const { field, group, page } of phones) {
    const f = field as PhoneField;
    // A form published before the name was reserved may have a question of its own there.
    const free = !index.fields.has(e164Key(f.id));
    const holders = group ? ((Array.isArray(out[group.id]) ? out[group.id] : []) as Row[]) : [out];
    holders.forEach((holder, i) => {
      const typed = holder[f.id];
      if (typeof typed !== "string") return;
      const { e164, real } = toE164(typed, f.defaultCountry);
      if (e164 && free) holder[e164Key(f.id)] = e164;
      if (f.strict && !real) {
        const at = group ? { rowId: (holder as Row)._rowId, rowIndex: i, key: `${group.id}[${i}].${f.id}` } : { key: f.id };
        errors.push({ fieldId: f.id, pageId: page.id, ...at, code: "invalid_phone", message: f.defaultCountry ? "Enter a phone number that works. Start it with + and the country code if it's from another country." : "Enter a phone number that works, starting with + and the country code." });
      }
    });
  }
  return { data: out, errors };
}
