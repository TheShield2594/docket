/**
 * Identifier rules. Field IDs are data keys and expression identifiers, so they
 * must stay stable and must not collide with expression keywords.
 */

/** Field, page and section IDs: lowercase slug starting with a letter. `_` and `$` prefixes are reserved. */
export const ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** Option values: stored as data, so they follow the same freeze rule as field IDs. */
export const OPTION_VALUE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** Words of the expression language that can't be used as field IDs. */
export const RESERVED_IDS: ReadonlySet<string> = new Set(["and", "or", "not", "in", "true", "false", "null"]);

/** Stored value for "Other" in a choice field with `allowOther`. */
export const OTHER_OPTION_VALUE = "_other";

/** Key holding the free text typed for "Other": `<fieldId>_other`. */
export const otherTextKey = (fieldId: string): string => `${fieldId}_other`;

/** Key holding a phone number as it's dialled from anywhere, such as `+447700900123`: `<fieldId>_e164`. Only the server adds it. */
export const e164Key = (fieldId: string): string => `${fieldId}_e164`;

/** Key that stores the stable ID of a repeating-group row. */
export const ROW_ID_KEY = "_rowId";

/** `HH:MM` on a 24-hour clock, which sorts and compares as text. */
export const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** `YYYY-MM-DD` with a real calendar date. */
export function isIsoDate(value: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1) return false;
  return d <= daysInMonth(y, mo);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}
