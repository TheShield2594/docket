import { evaluateSource, type Environment } from "../logic/evaluator";
import type { Value } from "../logic/values";
import { checkPattern } from "../schema/safe-pattern";
import type { Field, FileField } from "../schema/fields";
import { isChoiceField, isLocked, ratingScale } from "../schema/fields";
import { OTHER_OPTION_VALUE, ROW_ID_KEY, TIME_PATTERN, isIsoDate, otherTextKey } from "../schema/ids";
import { ADDRESS_PARTS, MAX_ADDRESS_PART, fileRefSchema, readAddress, readRanking, readSignature } from "../schema/response";
import { looksLikeDate } from "../schema/structure";
import type { FieldState, FormState, PreparedForm } from "./evaluate";
import { timeText } from "./text";

export interface AnswerError {
  fieldId: string;
  /** The page the field is on, so a multi-page form can send the respondent back to it. */
  pageId: string;
  /** Set for fields inside a repeating group. */
  rowId?: string;
  rowIndex?: number;
  /** Form-control name and anchor, e.g. `email` or `dependents[0].dep_name`. Links an error summary to its field. */
  key: string;
  code: AnswerErrorCode;
  /** Plain-language message for the respondent. */
  message: string;
}

export type AnswerErrorCode =
  | "required"
  | "invalid_type"
  | "too_short"
  | "too_long"
  | "pattern"
  | "not_integer"
  | "too_small"
  | "too_big"
  | "step"
  | "invalid_email"
  | "invalid_phone"
  | "invalid_date"
  | "date_too_early"
  | "date_too_late"
  | "invalid_time"
  | "time_too_early"
  | "time_too_late"
  /** Part of an address, ranking or signature is missing. */
  | "incomplete"
  | "unknown_option"
  | "other_text_required"
  | "too_few_selected"
  | "too_many_selected"
  | "too_many_files"
  | "file_too_big"
  | "file_type"
  /** Set by the server on submit: the upload expired or isn't one of this form's. */
  | "file_unavailable"
  | "too_few_rows"
  | "too_many_rows"
  | "invalid_row"
  | "rule";

export interface CheckOptions {
  /** Only check fields on these pages, e.g. the page the respondent is leaving. Omit to check everything (on submit). */
  pageIds?: readonly string[];
  /** Only check these sections, e.g. those one of several people fills in. */
  sectionIds?: readonly string[] | undefined;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_CHARS = /^\+?[0-9 ().-]{3,32}$/;

/**
 * Checks the visible answers against each field's rules. Hidden fields are never checked.
 * Pass the state from `evaluateForm` for the same answers. Errors come in document order.
 */
export function checkAnswers(form: PreparedForm, state: FormState, answers: unknown, options: CheckOptions = {}): AnswerError[] {
  const { index } = form;
  const raw = isPlainObject(answers) ? answers : {};
  const pages = options.pageIds ? new Set(options.pageIds) : null;
  const sections = options.sectionIds ? new Set(options.sectionIds) : null;
  const errors: AnswerError[] = [];

  for (const id of index.order) {
    const entry = index.fields.get(id)!;
    if (entry.group) continue;
    if (pages && !pages.has(entry.page.id)) continue;
    if (sections && !sections.has(entry.section.id)) continue;
    const s = state.fields[id]!;
    if (!s.visible) continue;
    const pageId = entry.page.id;
    const env = state.environment();

    if (entry.field.type === "group") {
      const group = entry.field;
      const value = raw[id];
      const add = (code: AnswerErrorCode, message: string) => errors.push({ fieldId: id, pageId, key: id, code, message });
      if (value !== undefined && !Array.isArray(value)) {
        add("invalid_type", "This answer isn't in the expected format.");
        continue;
      }
      const list = (value ?? []) as unknown[];
      const count = list.length;
      const min = Math.max(group.minRows ?? 0, s.required ? 1 : 0);
      if (count < min) {
        add(count === 0 ? "required" : "too_few_rows", count === 0 ? `Add at least ${rowsText(min)}.` : `Add at least ${rowsText(min)}. There ${count === 1 ? "is" : "are"} ${count} so far.`);
      }
      if (group.maxRows !== undefined && count > group.maxRows) add("too_many_rows", `Remove rows until there are no more than ${group.maxRows}.`);
      const seen = new Set<string>();
      list.forEach((row, rowIndex) => {
        const rowId = isPlainObject(row) ? row[ROW_ID_KEY] : undefined;
        if (!isPlainObject(row) || typeof rowId !== "string" || rowId === "" || seen.has(rowId)) {
          errors.push({ fieldId: id, pageId, key: `${id}[${rowIndex}]`, rowIndex, code: "invalid_row", message: "This row is damaged. Remove it and add it again." });
          return;
        }
        seen.add(rowId);
        const rowState = state.rows[id]![rowIndex]!;
        for (const child of group.fields) {
          const cs = rowState.fields[child.id]!;
          if (!cs.visible) continue;
          const at = { rowId, rowIndex, key: `${id}[${rowIndex}].${child.id}` };
          checkField(child, cs, row, state.environment({ group: id, rowIndex }), (code, message) =>
            errors.push({ fieldId: child.id, pageId, ...at, code, message }),
          );
        }
      });
      checkRules(group, env, (code, message) => errors.push({ fieldId: id, pageId, key: id, code, message }));
      continue;
    }

    checkField(entry.field, s, raw, env, (code, message) => errors.push({ fieldId: id, pageId, key: id, code, message }));
  }
  return errors;
}

/**
 * Whether a field would take this answer, as far as can be told without the others. Its rules
 * and date limits count, except where working them out means reading another answer: those are
 * checked when the form is sent. So it comes out the same whatever else has been filled in.
 * @param seen the answer as logic sees it
 */
export function accepted(field: Field, value: unknown, seen: Value, today: string): boolean {
  let alone = true;
  const env: Environment = { today, lookup: (id) => (id === field.id ? seen : ((alone = false), null)) };
  const settled = (expr: string) => {
    alone = true;
    evaluateSource(expr, env);
    return alone;
  };
  const limit = (bound: string | undefined) => (bound !== undefined && (looksLikeDate(bound) || settled(bound)) ? bound : undefined);
  const onItsOwn = {
    ...field,
    ...("validations" in field ? { validations: field.validations?.filter((r) => settled(r.expr)) } : {}),
    ...(field.type === "date" ? { min: limit(field.min), max: limit(field.max) } : {}),
  } as Field;
  let ok = true;
  checkField(onItsOwn, { visible: true, required: false, value: null }, { [field.id]: value }, env, () => (ok = false));
  return ok;
}

type Report = (code: AnswerErrorCode, message: string) => void;

function checkField(field: Field, s: FieldState, source: Record<string, unknown>, env: Environment, add: Report): void {
  if (field.type === "content" || field.type === "calculated" || field.type === "group" || field.type === "hidden") return;
  const value = source[field.id];
  const blank =
    isEmpty(value) || (isPlainObject(value) && ((field.type === "address" && !readAddress(value)) || (field.type === "signature" && !readSignature(value) && isEmpty(value.drawing))));

  if (blank) {
    if (s.required) add("required", requiredMessage(field));
    return;
  }

  switch (field.type) {
    case "text":
    case "long_text": {
      if (typeof value !== "string") return add("invalid_type", "Enter text.");
      if (!lengthOk(value, field.minLength, field.maxLength, add)) return;
      if (field.type === "text" && field.pattern && checkPattern(field.pattern).ok) {
        // Patterns are checked for safety when the form is saved; this re-check is cheap and keeps the server safe from old data.
        if (!new RegExp(field.pattern, "u").test(value)) return add("pattern", field.patternMessage ?? "Check the format of this answer.");
      }
      break;
    }
    case "number": {
      if (typeof value !== "number" || !Number.isFinite(value)) return add("invalid_type", "Enter a number.");
      if (field.integer && !Number.isInteger(value)) return add("not_integer", "Enter a whole number.");
      if (field.min !== undefined && value < field.min) return add("too_small", `Enter ${formatNumber(field.min)} or more.`);
      if (field.max !== undefined && value > field.max) return add("too_big", `Enter ${formatNumber(field.max)} or less.`);
      if (field.step !== undefined) {
        const steps = (value - (field.min ?? 0)) / field.step;
        if (Math.abs(steps - Math.round(steps)) > 1e-9) return add("step", `Enter a number in steps of ${formatNumber(field.step)}.`);
      }
      break;
    }
    case "email": {
      if (typeof value !== "string") return add("invalid_type", "Enter an email address.");
      const email = value.trim();
      if (email.length > (field.maxLength ?? 320)) return add("too_long", `Enter an email address of ${field.maxLength ?? 320} characters or fewer.`);
      if (!EMAIL.test(email)) return add("invalid_email", "Enter an email address like name@example.com.");
      break;
    }
    case "phone": {
      if (typeof value !== "string") return add("invalid_type", "Enter a phone number.");
      const digits = value.replace(/\D/g, "").length;
      if (!PHONE_CHARS.test(value.trim()) || digits < 5 || digits > 15) return add("invalid_phone", "Enter a phone number using digits, spaces, brackets or a leading +.");
      break;
    }
    case "date": {
      if (typeof value !== "string" || !isIsoDate(value)) return add("invalid_date", "Enter a real date.");
      const min = dateBound(field.min, env);
      const max = dateBound(field.max, env);
      if (min && value < min) return add("date_too_early", `Enter a date on or after ${readableDate(min)}.`);
      if (max && value > max) return add("date_too_late", `Enter a date on or before ${readableDate(max)}.`);
      break;
    }
    case "time": {
      if (typeof value !== "string" || !TIME_PATTERN.test(value)) return add("invalid_time", "Enter a real time.");
      if (field.min && value < field.min) return add("time_too_early", `Enter a time no earlier than ${timeText(field.min)}.`);
      if (field.max && value > field.max) return add("time_too_late", `Enter a time no later than ${timeText(field.max)}.`);
      break;
    }
    case "rating": {
      const { min, max } = ratingScale(field);
      if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) return add("invalid_type", `Choose from ${min} to ${max}.`);
      break;
    }
    case "ranking": {
      if (!Array.isArray(value)) return add("invalid_type", "Put the options in order.");
      const ranked = readRanking(value, field.options).length;
      if (ranked < field.options.length) return add("incomplete", `Put all ${field.options.length} in order. There ${ranked === 1 ? "is" : "are"} ${ranked} so far.`);
      break;
    }
    case "address": {
      const address = readAddress(value);
      if (!address) return add("invalid_type", "Enter an address.");
      if (!address.line1) return add("incomplete", "Enter the first line of the address.");
      if (!address.city) return add("incomplete", "Enter the town or city.");
      if (field.askCountry && !address.country) return add("incomplete", "Enter the country.");
      if (ADDRESS_PARTS.some((p) => (address[p]?.length ?? 0) > MAX_ADDRESS_PART)) return add("too_long", `Keep each part of the address to ${MAX_ADDRESS_PART} characters or fewer.`);
      break;
    }
    case "signature": {
      if (!isPlainObject(value)) return add("invalid_type", "Type your name to sign.");
      const signature = readSignature(value);
      if (!isEmpty(value.drawing) && !signature?.drawing) return add("invalid_type", "Clear the drawing and draw your signature again.");
      if (!signature?.name) return add("incomplete", "Type your name as well as drawing your signature.");
      if (signature.name.length > MAX_ADDRESS_PART) return add("too_long", `Enter a name of ${MAX_ADDRESS_PART} characters or fewer.`);
      break;
    }
    case "single_choice":
    case "dropdown": {
      if (typeof value !== "string") return add("invalid_type", "Choose one of the options.");
      if (!choiceAllowed(field, value)) return add("unknown_option", "Choose one of the options.");
      if (value === OTHER_OPTION_VALUE && isEmpty(trimmed(source[otherTextKey(field.id)]))) return add("other_text_required", 'Say what "Other" is.');
      break;
    }
    case "multi_choice": {
      if (!Array.isArray(value) || !value.every((v) => typeof v === "string")) return add("invalid_type", "Choose from the options.");
      const picked = value as string[];
      if (new Set(picked).size !== picked.length || !picked.every((v) => choiceAllowed(field, v))) return add("unknown_option", "Choose from the options.");
      if (field.minSelected !== undefined && picked.length < field.minSelected) return add("too_few_selected", `Choose at least ${field.minSelected}.`);
      if (field.maxSelected !== undefined && picked.length > field.maxSelected) return add("too_many_selected", `Choose no more than ${field.maxSelected}.`);
      if (picked.includes(OTHER_OPTION_VALUE) && isEmpty(trimmed(source[otherTextKey(field.id)]))) return add("other_text_required", 'Say what "Other" is.');
      break;
    }
    case "checkbox":
      if (typeof value !== "boolean") return add("invalid_type", "Tick or untick the box.");
      if (s.required && value !== true) return add("required", requiredMessage(field));
      break;
    case "file":
      if (!checkFiles(field, value, add)) return;
      break;
  }
  checkRules(field, env, add);
}

/**
 * Cross-field rules, run only once the field itself has a valid answer. A rule fails only when it
 * evaluates to exactly `false`; a null result (for example from a function given an empty input)
 * passes. Comparisons with an empty field are `false`, so a rule that reads another, optional
 * field should guard it: `start == null or end >= start`.
 */
function checkRules(field: Field, env: Environment, add: Report): void {
  if (!("validations" in field) || !field.validations) return;
  for (const rule of field.validations) {
    if (evaluateSource(rule.expr, env) === false) {
      add("rule", rule.message);
      return;
    }
  }
}

function checkFiles(field: FileField, value: unknown, add: Report): boolean {
  if (!Array.isArray(value) || !value.every((f) => fileRefSchema.safeParse(f).success)) {
    add("invalid_type", "Upload the file again.");
    return false;
  }
  const files = value as { name: string; size: number; mimeType: string }[];
  const max = field.maxFiles ?? 1;
  if (files.length > max) {
    add("too_many_files", max === 1 ? "Upload one file." : `Upload no more than ${max} files.`);
    return false;
  }
  if (field.maxSizeMb !== undefined) {
    const big = files.find((f) => f.size > field.maxSizeMb! * 1024 * 1024);
    if (big) {
      add("file_too_big", `"${big.name}" is bigger than ${formatNumber(field.maxSizeMb)} MB.`);
      return false;
    }
  }
  if (field.accept?.length) {
    const wrong = files.find((f) => !accepts(field.accept!, f));
    if (wrong) {
      add("file_type", `"${wrong.name}" isn't an accepted type. Upload ${field.accept.join(", ")}.`);
      return false;
    }
  }
  return true;
}

/** True if a file matches one of the field's `accept` rules (MIME type, `type/*` or `.ext`). */
export function accepts(accept: readonly string[], file: { name: string; mimeType: string }): boolean {
  const name = file.name.toLowerCase();
  const mime = file.mimeType.toLowerCase();
  return accept.some((rule) => {
    const r = rule.toLowerCase();
    if (r.startsWith(".")) return name.endsWith(r);
    if (r.endsWith("/*")) return mime.startsWith(r.slice(0, -1));
    return mime === r;
  });
}

function choiceAllowed(field: Field, value: string): boolean {
  if (!isChoiceField(field)) return false;
  if (value === OTHER_OPTION_VALUE) return "allowOther" in field && field.allowOther === true;
  return field.options.some((o) => o.value === value);
}

function lengthOk(value: string, min: number | undefined, max: number | undefined, add: Report): boolean {
  const length = [...value].length;
  if (min !== undefined && length < min) {
    add("too_short", `Enter at least ${min} ${min === 1 ? "character" : "characters"}.`);
    return false;
  }
  if (max !== undefined && length > max) {
    add("too_long", `Enter ${max} ${max === 1 ? "character" : "characters"} or fewer.`);
    return false;
  }
  return true;
}

function dateBound(bound: string | undefined, env: Environment): string | null {
  if (bound === undefined) return null;
  if (looksLikeDate(bound)) return isIsoDate(bound) ? bound : null;
  const v = evaluateSource(bound, env);
  return typeof v === "string" && isIsoDate(v) ? v : null;
}

function requiredMessage(field: Field): string {
  if (isLocked(field)) return "Open the form from the link you were sent. That's what fills this in.";
  switch (field.type) {
    case "single_choice":
    case "dropdown":
      return "Choose an option.";
    case "multi_choice":
      return "Choose at least one option.";
    case "checkbox":
      return "Tick this box to continue.";
    case "file":
      return "Upload a file.";
    case "date":
      return "Enter a date.";
    case "time":
      return "Enter a time.";
    case "rating":
      return "Choose a score.";
    case "ranking":
      return "Put the options in order.";
    case "address":
      return "Enter an address.";
    case "signature":
      return "Type your name to sign.";
    default:
      return "Answer this question.";
  }
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const trimmed = (v: unknown) => (typeof v === "string" ? v.trim() : v);
const isEmpty = (v: unknown) => v === undefined || v === null || (typeof v === "string" && v.trim() === "") || (Array.isArray(v) && v.length === 0);
const rowsText = (n: number) => (n === 1 ? "1 row" : `${n} rows`);
const formatNumber = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 10 });

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
function readableDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return `${d} ${MONTHS[m - 1]} ${y}`;
}
