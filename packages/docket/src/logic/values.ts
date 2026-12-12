/** Runtime values an expression can produce. */
export type Value = null | boolean | number | string | Value[] | RowValue;

/** A repeating-group row, as seen from an expression. */
export type RowValue = { readonly [key: string]: unknown };

/** Normalises raw answer data into a `Value`. `undefined`, NaN and ±Infinity become `null`. */
export function toValue(raw: unknown): Value {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "number") return Number.isFinite(raw) ? raw : null;
  if (typeof raw === "string" || typeof raw === "boolean") return raw;
  if (Array.isArray(raw)) return raw.map(toValue);
  if (typeof raw === "object") return raw as RowValue;
  return null;
}

export function isRow(v: Value): v is RowValue {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}

/** null, false, 0, "" and [] are false. Everything else is true. */
export function truthy(v: Value): boolean {
  if (v === null || v === false || v === 0 || v === "") return false;
  if (Array.isArray(v)) return v.length > 0;
  return true;
}

export function equals(a: Value, b: Value): boolean {
  if (a === null || b === null) return a === b;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((item, i) => equals(item, b[i]!));
  }
  if (isRow(a) || isRow(b)) return a === b;
  return a === b;
}

/** Friendly type name for error messages. */
export function typeName(v: Value): string {
  if (v === null) return "empty";
  if (Array.isArray(v)) return "a list";
  switch (typeof v) {
    case "boolean":
      return "yes/no";
    case "number":
      return "a number";
    case "string":
      return "text";
    default:
      return "a row";
  }
}
