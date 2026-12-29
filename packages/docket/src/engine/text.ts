import type { Field } from "../schema/fields";
import { hasOptions } from "../schema/fields";
import { OTHER_OPTION_VALUE, otherTextKey, TIME_PATTERN } from "../schema/ids";
import { ADDRESS_PARTS, readAddress, readRanking, readSignature } from "../schema/response";

/** What an option is called, with what was typed for "Other". */
export function optionText(field: Field, value: unknown, holder: Record<string, unknown>): string {
  if (value === OTHER_OPTION_VALUE) {
    const other = holder[otherTextKey(field.id)];
    return typeof other === "string" && other ? `Other: ${other}` : "Other";
  }
  return (hasOptions(field) ? field.options : []).find((o) => o.value === value)?.label ?? String(value);
}

/** `14:30` as `2:30 PM`. Fixed locale so server and browser say the same. */
export function timeText(value: string): string {
  if (!TIME_PATTERN.test(value)) return value;
  // Newer Intl data puts a narrow no-break space there, and older data an ordinary one.
  return new Intl.DateTimeFormat("en-US", { timeStyle: "short", timeZone: "UTC" }).format(new Date(`1970-01-01T${value}:00Z`)).replace(/\s/g, " ");
}

/** An address on one line. */
export function addressText(value: unknown): string {
  const address = readAddress(value);
  return address ? ADDRESS_PARTS.flatMap((p) => address[p] ?? []).join(", ") : "";
}

/**
 * An answer in words where what's stored isn't what people chose or typed, for `{{ }}` in
 * other text. Null for the types whose value reads well as it is.
 */
export function pipedText(field: Field, holder: Record<string, unknown>): string | null {
  const value = holder[field.id];
  switch (field.type) {
    case "single_choice":
    case "dropdown":
      return typeof value === "string" && value ? optionText(field, value, holder) : "";
    case "multi_choice":
      return Array.isArray(value) ? value.map((v) => optionText(field, v, holder)).join(", ") : "";
    case "ranking":
      return readRanking(value, field.options).map((v) => optionText(field, v, holder)).join(", ");
    case "time":
      return typeof value === "string" ? timeText(value) : "";
    case "address":
      return addressText(value);
    case "signature":
      return readSignature(value)?.name ?? "";
    default:
      return null;
  }
}
