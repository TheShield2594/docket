import { checkPattern } from "./safe-pattern";
import type { Field, GroupField } from "./fields";
import { canPrefill, hasOptions, isLocked } from "./fields";
import type { FormDefinition, Page, Section } from "./form";
import { RESERVED_DOCKET_IDS } from "./form";
import { e164Key, isIsoDate, otherTextKey } from "./ids";

export type IssuePath = (string | number)[];

export interface Issue {
  /** JSON path into the form definition, e.g. `["pages", 0, "sections", 1, "fields", 2, "visibleIf"]`. */
  path: IssuePath;
  code: string;
  message: string;
  /** Defaults to "error". Warnings don't block saving or publishing. */
  severity?: "error" | "warning";
  /** For problems inside an expression or template: the character range it's about. */
  span?: { start: number; end: number };
}

/** A question has the name kept for a phone number's standard form. A new one can't be published. */
export const PHONE_KEY_TAKEN = "reserved_phone_key";

export interface FieldEntry {
  field: Field;
  /** The repeating group containing this field, or `null` for top-level fields. */
  group: GroupField | null;
  page: Page;
  section: Section;
  path: IssuePath;
}

export interface FormIndex {
  /** Every field by ID, including fields inside groups. First occurrence wins on duplicates. */
  fields: Map<string, FieldEntry>;
  /** Field IDs in document order (a group comes before its children). */
  order: string[];
}

export function indexForm(def: FormDefinition): FormIndex {
  const fields = new Map<string, FieldEntry>();
  const order: string[] = [];
  const add = (entry: FieldEntry) => {
    if (fields.has(entry.field.id)) return;
    fields.set(entry.field.id, entry);
    order.push(entry.field.id);
  };
  def.pages.forEach((page, pi) => {
    page.sections.forEach((section, si) => {
      section.fields.forEach((field, fi) => {
        const path: IssuePath = ["pages", pi, "sections", si, "fields", fi];
        add({ field, group: null, page, section, path });
        if (field.type === "group") {
          field.fields.forEach((child, ci) => {
            add({ field: child, group: field, page, section, path: [...path, "fields", ci] });
          });
        }
      });
    });
  });
  return { fields, order };
}

/**
 * Checks the rules Zod can't express on its own: uniqueness of IDs across the
 * whole form, option values, consistent min/max pairs and pattern safety.
 * Assumes the definition already passed `formDefinitionSchema`.
 */
export function checkStructure(def: FormDefinition): Issue[] {
  const issues: Issue[] = [];
  const pageIds = new Map<string, IssuePath>();
  const sectionIds = new Map<string, IssuePath>();
  const fieldIds = new Map<string, IssuePath>();

  const claim = (seen: Map<string, IssuePath>, id: string, path: IssuePath, kind: string) => {
    const first = seen.get(id);
    if (first) {
      issues.push({ path: [...path, "id"], code: `duplicate_${kind}_id`, message: `The ${kind} ID "${id}" is already used. IDs must be unique across the form.` });
    } else {
      seen.set(id, path);
    }
  };

  def.pages.forEach((page, pi) => {
    const pagePath: IssuePath = ["pages", pi];
    claim(pageIds, page.id, pagePath, "page");
    page.sections.forEach((section, si) => {
      const sectionPath: IssuePath = [...pagePath, "sections", si];
      claim(sectionIds, section.id, sectionPath, "section");
      section.fields.forEach((field, fi) => {
        const fieldPath: IssuePath = [...sectionPath, "fields", fi];
        claim(fieldIds, field.id, fieldPath, "field");
        checkField(field, fieldPath, issues);
        if (isLocked(field) && !canPrefill(field)) issues.push(cantLock(fieldPath));
        if (field.type === "group") {
          field.fields.forEach((child, ci) => {
            const childPath: IssuePath = [...fieldPath, "fields", ci];
            claim(fieldIds, child.id, childPath, "field");
            checkField(child, childPath, issues);
            if (isLocked(child)) issues.push(cantLock(childPath));
          });
        }
      });
    });
  });

  // "Other" free text is stored under `<id>_other`, so no field may take that ID.
  const index = indexForm(def);
  for (const { field } of index.fields.values()) {
    if ((field.type === "single_choice" || field.type === "multi_choice") && field.allowOther) {
      const key = otherTextKey(field.id);
      const clash = fieldIds.get(key);
      if (clash) {
        issues.push({ path: [...clash, "id"], code: "reserved_other_key", message: `"${key}" is reserved for the "Other" answer of "${field.id}".` });
      }
    }
    // The same goes for the copy of a phone number that the server works out.
    if (field.type === "phone" && fieldIds.has(e164Key(field.id))) {
      // Only a warning: a form published before the name was reserved has to go on working.
      const key = e164Key(field.id);
      issues.push({ path: [...fieldIds.get(key)!, "id"], code: PHONE_KEY_TAKEN, severity: "warning", message: `"${key}" is reserved for the standard form of the phone number in "${field.id}". Give this question another ID.` });
    }
  }

  const { statuses, outcomes, reasonRequiredFor } = def.settings.docket;
  const docketPath = ["settings", "docket"];
  const seen = new Set<string>();
  for (const [key, ids] of [["statuses", statuses], ["outcomes", outcomes]] as const) {
    ids.forEach((id, i) => {
      if (seen.has(id)) {
        issues.push({ path: [...docketPath, key, i], code: "duplicate_status", message: `"${id}" is used more than once across statuses and outcomes.` });
      }
      seen.add(id);
      if ((RESERVED_DOCKET_IDS as readonly string[]).includes(id)) {
        issues.push({ path: [...docketPath, key, i], code: "reserved_status", message: `"${id}" is reserved for the inbox's own groups.` });
      }
    });
  }
  reasonRequiredFor.forEach((id, i) => {
    if (!outcomes.includes(id)) {
      issues.push({ path: [...docketPath, "reasonRequiredFor", i], code: "unknown_outcome", message: `"${id}" isn't one of this form's outcomes.` });
    }
  });
  const until = def.settings.respondentEdit.untilStatus;
  if (until !== undefined && !statuses.includes(until)) {
    issues.push({ path: ["settings", "respondentEdit", "untilStatus"], code: "unknown_status", message: `"${until}" isn't one of this form's statuses.` });
  }
  checkPeople(def, sectionIds, issues);
  const { logo } = def.theme;
  if (logo && !logo.alt.trim() && !logo.decorative) {
    issues.push({ path: ["theme", "logo", "alt"], code: "logo_needs_words", message: "Say what the logo shows, for people who can't see it, or mark it as decorative." });
  }
  const emailTo = def.settings.receipt.email?.fieldId;
  if (emailTo !== undefined) {
    const entry = index.fields.get(emailTo);
    if (entry?.field.type !== "email" || entry.group) {
      issues.push({ path: ["settings", "receipt", "email", "fieldId"], code: "unknown_email_field", message: `The emailed receipt goes to the answer of "${emailTo}", which isn't an email question outside a repeating group. Choose another, or turn it off.` });
    }
  }
  return issues;
}

/** Which person fills in a section, by their place in the order. -1 if none does, or if one person fills in everything. */
export const fillerOf = (def: FormDefinition, sectionId: string): number => (def.settings.participants ?? []).findIndex((p) => p.sections.includes(sectionId));

function checkPeople(def: FormDefinition, sectionIds: Map<string, IssuePath>, issues: Issue[]): void {
  const people = def.settings.participants;
  if (!people.length) return;
  const at: IssuePath = ["settings", "participants"];
  if (people.length === 1) issues.push({ path: at, code: "one_person", message: "Add a second person, or turn this off so that one person fills in everything." });
  const seen = new Set<string>();
  const filler = new Map<string, string>();
  people.forEach((p, i) => {
    if (seen.has(p.id)) issues.push({ path: [...at, i, "id"], code: "duplicate_person_id", message: `The ID "${p.id}" is used by two people.` });
    seen.add(p.id);
    if (!p.sections.length) issues.push({ path: [...at, i, "sections"], code: "nothing_to_fill", message: `${p.label} has nothing to fill in. Give them a section, or take them out.` });
    p.sections.forEach((id, si) => {
      const taken = filler.get(id);
      if (!sectionIds.has(id)) issues.push({ path: [...at, i, "sections", si], code: "unknown_section", message: `There's no section with the ID "${id}".` });
      else if (taken !== undefined) issues.push({ path: [...at, i, "sections", si], code: "section_taken", message: `The section "${id}" is filled in by both ${taken} and ${p.label}. Only one person can.` });
      else filler.set(id, p.label);
    });
    if (p.moveTo !== undefined && !def.settings.docket.statuses.includes(p.moveTo)) issues.push({ path: [...at, i, "moveTo"], code: "unknown_status", message: `"${p.moveTo}" isn't one of this form's statuses.` });
  });
  def.pages.forEach((page, pi) =>
    page.sections.forEach((s, si) => {
      if (s.fields.length && !filler.has(s.id)) issues.push({ path: ["pages", pi, "sections", si], code: "nobody_fills", message: "Nobody fills in this section. Choose who does in Settings, under Several people." });
    }),
  );
}

const cantLock = (path: IssuePath): Issue => ({ path: [...path, "prefill"], code: "cant_lock", message: "A link can't fill in this question, so it can't be locked to one. That goes for questions in repeating groups, and boxes that have to be ticked." });

function checkField(field: Field, path: IssuePath, issues: Issue[]): void {
  const range = (lo: number | undefined, hi: number | undefined, loKey: string, hiKey: string) => {
    if (lo !== undefined && hi !== undefined && lo > hi) {
      issues.push({ path: [...path, loKey], code: "invalid_range", message: `${loKey} can't be greater than ${hiKey}.` });
    }
  };

  if (hasOptions(field)) {
    const seen = new Set<string>();
    field.options.forEach((opt, oi) => {
      if (seen.has(opt.value)) {
        issues.push({ path: [...path, "options", oi, "value"], code: "duplicate_option", message: `The option value "${opt.value}" is used twice.` });
      }
      seen.add(opt.value);
    });
  }

  switch (field.type) {
    case "text":
      range(field.minLength, field.maxLength, "minLength", "maxLength");
      if (field.pattern !== undefined) {
        const check = checkPattern(field.pattern);
        if (!check.ok) issues.push({ path: [...path, "pattern"], code: "unsafe_pattern", message: check.reason });
      }
      break;
    case "long_text":
      range(field.minLength, field.maxLength, "minLength", "maxLength");
      break;
    case "number":
      range(field.min, field.max, "min", "max");
      break;
    case "multi_choice": {
      range(field.minSelected, field.maxSelected, "minSelected", "maxSelected");
      const available = field.options.length + (field.allowOther ? 1 : 0);
      if (field.minSelected !== undefined && field.minSelected > available) {
        issues.push({ path: [...path, "minSelected"], code: "invalid_range", message: "minSelected is more than the number of options." });
      }
      break;
    }
    case "date":
      if (field.min !== undefined && looksLikeDate(field.min) && !isIsoDate(field.min)) {
        issues.push({ path: [...path, "min"], code: "invalid_date", message: `"${field.min}" isn't a valid date.` });
      }
      if (field.max !== undefined && looksLikeDate(field.max) && !isIsoDate(field.max)) {
        issues.push({ path: [...path, "max"], code: "invalid_date", message: `"${field.max}" isn't a valid date.` });
      }
      if (field.min && field.max && isIsoDate(field.min) && isIsoDate(field.max) && field.min > field.max) {
        issues.push({ path: [...path, "min"], code: "invalid_range", message: "min can't be later than max." });
      }
      break;
    case "time":
      if (field.min && field.max && field.min > field.max) {
        issues.push({ path: [...path, "min"], code: "invalid_range", message: "min can't be later than max." });
      }
      break;
    case "group":
      range(field.minRows, field.maxRows, "minRows", "maxRows");
      break;
    case "calculated":
      if (field.format === "currency" && !field.currency) {
        issues.push({ path: [...path, "currency"], code: "missing_currency", message: "Set a currency for a currency-formatted field." });
      }
      break;
  }
}

/** A date bound that's written as a literal date (rather than an expression like `today()`). */
export function looksLikeDate(bound: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(bound);
}
