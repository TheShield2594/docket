import { evaluateSource, type Diagnostic, type Environment } from "../logic/evaluator";
import { renderTemplate } from "../logic/template";
import { compile } from "../logic/parser";
import { toValue, truthy, type Value } from "../logic/values";
import type { Field, GroupField } from "../schema/fields";
import type { FormDefinition, Page, Section } from "../schema/form";
import { OTHER_OPTION_VALUE, ROW_ID_KEY, otherTextKey } from "../schema/ids";
import { readAddress, readRanking, readSignature, type ResponseData, type Row } from "../schema/response";
import type { FormIndex } from "../schema/structure";
import { addressText, pipedText, hiddenValue } from "./text";

/** A form that passed `validateFormDefinition`, with its index and evaluation order. */
export interface PreparedForm {
  definition: FormDefinition;
  index: FormIndex;
  /** Field IDs in dependency order, from `analyzeForm`. */
  order: string[];
}

export interface EvaluateOptions {
  /** Today's date, `YYYY-MM-DD`, in the form's time zone (see `todayIn`). */
  today: string;
  /** Receives problems found while running logic, e.g. for the logic tester. */
  report?: (problem: LogicProblem) => void;
  /**
   * Questions whose answers were redacted since. The rest is then shown as it was stored: with
   * answers missing, working it out again would hide some and give others a different result.
   */
  redacted?: readonly string[] | undefined;
}

export interface LogicProblem extends Diagnostic {
  fieldId: string;
  /** Which expression: "visibleIf", "expr", "requiredIf", "validations.0", … */
  where: string;
  rowIndex?: number;
}

export interface FieldState {
  /** Shown to the respondent: its page, section, group (and row) and its own `visibleIf` all allow it. */
  visible: boolean;
  /** Must be answered. Only ever true for visible fields. */
  required: boolean;
  /** The value logic sees: the answer, or the calculated result; `null` when hidden or unanswered. */
  value: Value;
}

export interface RowRef {
  group: string;
  rowIndex: number;
}

export interface RowState {
  rowId: string;
  fields: Record<string, FieldState>;
}

export interface FormState {
  pages: Record<string, { visible: boolean }>;
  sections: Record<string, { visible: boolean }>;
  /** Top-level fields and groups. */
  fields: Record<string, FieldState>;
  /** For each repeating group, one entry per row, in order. */
  rows: Record<string, RowState[]>;
  /**
   * What to store: answers to visible fields only (hidden ones are dropped, as decided in
   * DECIDE-4), calculated values worked out here (the client's are ignored), and nothing for
   * content fields or unknown keys. Unanswered fields are absent.
   */
  data: ResponseData;
  /** Runs `{{ }}` placeholders in a label or text, at top level or inside a group row. */
  render(text: string, at?: RowRef): string;
  /** An expression environment over this state, at top level or inside a group row. */
  environment(at?: RowRef): Environment;
}

/** The same with only these sections shown, and pages with one in them. Logic still sees every answer. */
export function onlySections(state: FormState, def: FormDefinition, ids: readonly string[]): FormState {
  const shown = (id: string) => ids.includes(id) && state.sections[id]?.visible === true;
  return {
    ...state,
    sections: Object.fromEntries(Object.keys(state.sections).map((id) => [id, { visible: shown(id) }])),
    pages: Object.fromEntries(def.pages.map((p) => [p.id, { visible: p.sections.some((s) => shown(s.id)) }])),
  };
}

type Raw = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Raw => typeof v === "object" && v !== null && !Array.isArray(v);

/**
 * Works out what the respondent sees and what gets stored, for one set of answers.
 * The same function runs in the browser (for instant feedback) and on the server (whose
 * result is final). It never throws on bad answers: those are left for `checkAnswers`.
 */
export function evaluateForm(form: PreparedForm, answers: unknown, options: EvaluateOptions): FormState {
  const { definition: def, index, order } = form;
  const raw: Raw = isPlainObject(answers) ? answers : {};
  const today = options.today;
  const redacted = options.redacted?.length ? new Set(options.redacted) : null;
  /** Was asked, whatever the logic makes of what's left. */
  const wasAsked = (id: string, holder: Raw) => redacted !== null && (redacted.has(id) || holder[id] !== undefined);

  const top = new Map<string, FieldState>();
  const rows = new Map<string, RowState[]>();
  const rawRows = new Map<string, Raw[]>();
  const pageVisible = new Map<Page, boolean>();
  const sectionVisible = new Map<Section, boolean>();

  for (const [id, entry] of index.fields) {
    if (entry.group) continue;
    if (entry.field.type === "group") {
      const list = Array.isArray(raw[id]) ? (raw[id] as unknown[]).filter(isPlainObject) : [];
      rawRows.set(id, list);
      rows.set(
        id,
        list.map((r, i) => ({ rowId: typeof r[ROW_ID_KEY] === "string" ? (r[ROW_ID_KEY] as string) : `row${i + 1}`, fields: {} })),
      );
    }
    top.set(id, { visible: false, required: false, value: answerValue(entry.field, raw[id]) });
  }
  for (const [id, entry] of index.fields) {
    if (!entry.group) continue;
    const list = rawRows.get(entry.group.id)!;
    rows.get(entry.group.id)!.forEach((row, i) => {
      row.fields[id] = { visible: false, required: false, value: answerValue(entry.field, list[i]![id]) };
    });
  }

  const report = (fieldId: string, where: string, rowIndex?: number) =>
    options.report && ((d: Diagnostic) => options.report!({ ...d, fieldId, where, ...(rowIndex === undefined ? {} : { rowIndex }) }));

  const groupValue = (group: GroupField): Value => {
    const groupState = top.get(group.id)!;
    if (!groupState.visible) return null;
    return rows.get(group.id)!.map((row) => {
      const obj: Record<string, Value> = {};
      for (const child of group.fields) {
        const s = row.fields[child.id]!;
        obj[child.id] = s.visible ? s.value : null;
      }
      return obj;
    });
  };

  const topLookup = (id: string): Value => {
    const entry = index.fields.get(id);
    if (!entry || entry.group) return null;
    if (entry.field.type === "group") return groupValue(entry.field);
    const s = top.get(id)!;
    return s.visible ? s.value : null;
  };

  const envFor = (fieldId: string, where: string, at?: { group: GroupField; rowIndex: number }): Environment => {
    if (!at) return { lookup: topLookup, today, report: report(fieldId, where) };
    const row = rows.get(at.group.id)![at.rowIndex]!;
    return {
      lookup: (id) => {
        const s = row.fields[id];
        if (s) return s.visible ? s.value : null;
        return topLookup(id);
      },
      index: at.rowIndex,
      today,
      report: report(fieldId, where, at.rowIndex),
    };
  };

  const condition = (source: string | undefined, env: () => Environment): boolean => (source === undefined ? true : truthy(evaluateSource(source, env())));

  const containerVisible = (page: Page, section: Section, fieldId: string): boolean => {
    if (!pageVisible.has(page)) pageVisible.set(page, condition(page.visibleIf, () => envFor(fieldId, "page.visibleIf")));
    if (!pageVisible.get(page)) return false;
    if (!sectionVisible.has(section)) sectionVisible.set(section, condition(section.visibleIf, () => envFor(fieldId, "section.visibleIf")));
    return sectionVisible.get(section)!;
  };

  const calculate = (field: Field, env: Environment, holder: Raw): Value => {
    if (field.type !== "calculated") return null;
    if (redacted) return storable(toValue(holder[field.id]));
    return storable(evaluateSource(field.expr, env));
  };

  // Visibility and calculated values, in dependency order.
  for (const id of order) {
    const entry = index.fields.get(id)!;
    const { field, group } = entry;
    if (!group) {
      const s = top.get(id)!;
      // Nobody sees a hidden field, so where it is and what's been answered make no difference to it.
      if (field.type === "hidden") {
        s.visible = true;
        continue;
      }
      s.visible = (containerVisible(entry.page, entry.section, id) && condition(field.visibleIf, () => envFor(id, "visibleIf"))) || wasAsked(id, raw);
      if (s.visible && field.type === "calculated") s.value = calculate(field, envFor(id, "expr"), raw);
      continue;
    }
    const groupVisible = top.get(group.id)!.visible;
    rows.get(group.id)!.forEach((row, rowIndex) => {
      const s = row.fields[id]!;
      const at = { group, rowIndex };
      const holder = rawRows.get(group.id)![rowIndex]!;
      s.visible = groupVisible && (condition("visibleIf" in field ? field.visibleIf : undefined, () => envFor(id, "visibleIf", at)) || wasAsked(id, holder));
      if (s.visible && field.type === "calculated") s.value = calculate(field, envFor(id, "expr", at), holder);
    });
  }

  // Required state, once every value is known.
  const requiredOf = (field: Field, env: () => Environment): boolean => {
    if (!("required" in field) && !("requiredIf" in field)) return false;
    if ("required" in field && field.required) return true;
    return "requiredIf" in field && field.requiredIf !== undefined && truthy(evaluateSource(field.requiredIf, env()));
  };
  for (const [id, entry] of index.fields) {
    const { field, group } = entry;
    if (!group) {
      const s = top.get(id)!;
      s.required = s.visible && requiredOf(field, () => envFor(id, "requiredIf"));
      continue;
    }
    rows.get(group.id)!.forEach((row, rowIndex) => {
      const s = row.fields[id]!;
      s.required = s.visible && requiredOf(field, () => envFor(id, "requiredIf", { group, rowIndex }));
    });
  }

  // What to store.
  const data: ResponseData = {};
  const keep = (field: Field, s: FieldState, source: Raw, out: Record<string, unknown>) => {
    if (!s.visible || field.type === "content" || field.type === "group") return;
    let stored = field.type === "calculated" ? s.value : source[field.id];
    // Unanswered means absent (DECIDE-6): blank text and empty lists aren't stored either.
    if (stored === undefined || stored === null || (typeof stored === "string" && stored.trim() === "") || (Array.isArray(stored) && stored.length === 0)) return;
    if (field.type === "email" && typeof stored === "string") stored = normaliseEmail(stored);
    else if (field.type === "address") stored = readAddress(stored);
    else if (field.type === "signature") stored = readSignature(stored);
    else if (field.type === "hidden") stored = hiddenValue(stored);
    else if (field.type === "ranking") stored = readRanking(stored, field.options);
    if (stored === null || (Array.isArray(stored) && !stored.length)) return;
    out[field.id] = stored;
    if ((field.type === "single_choice" || field.type === "multi_choice") && field.allowOther) {
      const chose = Array.isArray(stored) ? stored.includes(OTHER_OPTION_VALUE) : stored === OTHER_OPTION_VALUE;
      const text = source[otherTextKey(field.id)];
      if (chose && typeof text === "string") out[otherTextKey(field.id)] = text;
    }
  };
  for (const [id, entry] of index.fields) {
    if (entry.group) continue;
    const s = top.get(id)!;
    if (entry.field.type === "group") {
      if (!s.visible) continue;
      const group = entry.field;
      data[id] = rows.get(id)!.map((row, i) => {
        const out: Record<string, unknown> = { [ROW_ID_KEY]: row.rowId };
        for (const child of group.fields) keep(child, row.fields[child.id]!, rawRows.get(id)![i]!, out);
        return out as Row;
      });
      continue;
    }
    keep(entry.field, s, raw, data as Record<string, unknown>);
  }

  const fields: Record<string, FieldState> = Object.fromEntries(top);
  const pages: Record<string, { visible: boolean }> = {};
  const sections: Record<string, { visible: boolean }> = {};
  const holdsSome = (section: Section) => section.fields.some((f) => f.type !== "hidden" && wasAsked(f.id, raw));
  for (const page of def.pages) {
    const pv = (pageVisible.get(page) ?? condition(page.visibleIf, () => envFor("", "page.visibleIf"))) || page.sections.some(holdsSome);
    pages[page.id] = { visible: pv };
    for (const section of page.sections) {
      const sv = pv && ((sectionVisible.get(section) ?? condition(section.visibleIf, () => envFor("", "section.visibleIf"))) || holdsSome(section));
      sections[section.id] = { visible: sv };
    }
  }

  const scopeOf = (at?: RowRef) => {
    const groupEntry = at && index.fields.get(at.group);
    return groupEntry && groupEntry.field.type === "group" && rows.get(at.group)?.[at.rowIndex] ? { group: groupEntry.field, rowIndex: at.rowIndex } : undefined;
  };
  /** What a placeholder that's just one question says, where that isn't simply its value. */
  const answerInWords = (source: string, at?: { group: GroupField; rowIndex: number }): string | null => {
    let id: string;
    try {
      const node = compile(source);
      if (node.type !== "ref" || node.path.length !== 1) return null;
      id = node.path[0]!;
    } catch {
      return null;
    }
    const entry = index.fields.get(id);
    if (!entry || (entry.group && entry.group.id !== at?.group.id)) return null;
    const s = entry.group ? rows.get(entry.group.id)![at!.rowIndex]!.fields[id]! : top.get(id)!;
    return s.visible ? pipedText(entry.field, entry.group ? rawRows.get(entry.group.id)![at!.rowIndex]! : raw) : null;
  };
  const render = (text: string, at?: RowRef) => {
    const scope = scopeOf(at);
    return renderTemplate(text, (source) => answerInWords(source, scope) ?? evaluateSource(source, envFor("", "template", scope)));
  };
  const environment = (at?: RowRef): Environment => {
    const { report: _ignored, ...env } = envFor("", "check", scopeOf(at));
    return env;
  };

  return { pages, sections, fields, rows: Object.fromEntries(rows), data, render, environment };
}

/** The answer as logic sees it. Wrongly typed answers read as `null` (and fail `checkAnswers`). */
export function answerValue(field: Field, value: unknown): Value {
  if (value === undefined || value === null) return null;
  switch (field.type) {
    case "number":
      return typeof value === "number" && Number.isFinite(value) ? value : null;
    case "checkbox":
      return typeof value === "boolean" ? value : null;
    case "multi_choice":
      return Array.isArray(value) && value.every((v) => typeof v === "string") ? value : null;
    case "rating":
      return typeof value === "number" && Number.isInteger(value) ? value : null;
    case "ranking": {
      const ranked = readRanking(value, field.options);
      return ranked.length ? ranked : null;
    }
    // On one line, so it can be joined, searched and checked for being empty like any text.
    case "address":
      return addressText(value) || null;
    case "signature":
      return readSignature(value)?.name || null;
    case "hidden":
      return hiddenValue(value);
    case "file":
      // Logic sees the number of files, so `proof_files > 0` and `if(proof_files, …)` both work.
      return Array.isArray(value) ? value.length : null;
    case "group":
    case "content":
    case "calculated":
      return null;
    default:
      return typeof value === "string" ? value : null;
  }
}

/** Trimmed, with the domain lowercased. The part before "@" is left alone: some mail servers treat it as case-sensitive. */
export function normaliseEmail(email: string): string {
  const trimmed = email.trim();
  const at = trimmed.lastIndexOf("@");
  return at === -1 ? trimmed : trimmed.slice(0, at) + trimmed.slice(at).toLowerCase();
}

/** Calculated results are stored, so only plain scalars are kept. */
function storable(v: Value): Value {
  const value = toValue(v);
  return typeof value === "number" || typeof value === "string" || typeof value === "boolean" ? value : null;
}

