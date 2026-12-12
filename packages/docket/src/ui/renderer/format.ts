import type { CalculatedField } from "../../schema/fields";
import { isIsoDate } from "../../schema/ids";

/** Calculated values as people read them. Fixed locale so server and browser render the same text. */
export function formatCalculated(field: CalculatedField, value: unknown, locale = "en"): string {
  if (value === null || value === undefined || value === "") return "";
  switch (field.format) {
    case "currency":
      return typeof value === "number"
        ? new Intl.NumberFormat(locale, { style: "currency", currency: field.currency ?? "USD" }).format(value)
        : String(value);
    case "percent":
      return typeof value === "number" ? new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 }).format(value) : String(value);
    case "date":
      return typeof value === "string" && isIsoDate(value)
        ? new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${value}T00:00:00Z`))
        : String(value);
    case "text":
      return String(value);
    default:
      if (typeof value === "number") return new Intl.NumberFormat(locale, { maximumFractionDigits: 10 }).format(value);
      if (typeof value === "boolean") return value ? "Yes" : "No";
      return String(value);
  }
}

/** Reads a number as typed: commas and spaces allowed. Anything else stays as the typed text (and fails the check). */
export function parseNumberInput(text: string): number | string | undefined {
  const t = text.trim();
  if (t === "") return undefined;
  const cleaned = t.replace(/[,\s]/g, "");
  return /^[-+]?(\d+\.?\d*|\.\d+)$/.test(cleaned) ? Number(cleaned) : text;
}
