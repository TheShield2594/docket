/**
 * What publishing a draft would change about the form's data.
 *
 * This is how "editing a published form never silently changes its data
 * structure" is kept: before a new version is created, the draft is compared
 * with every version published so far, and the owner sees (and confirms) each
 * change. Changes that would let one data key mean two different shapes are
 * blocked outright.
 */
import type { Field, FieldType, GroupField } from "./fields";
import { hasOptions, ratingScale, storesValue } from "./fields";
import type { FormDefinition } from "./form";

export type ChangeSeverity = "blocked" | "warning" | "info";

export type ChangeKind =
  | "field_added"
  | "field_removed"
  | "type_changed"
  | "group_changed"
  | "id_reused"
  | "option_added"
  | "option_removed"
  | "scale_changed"
  | "now_required"
  | "label_changed"
  | "status_removed"
  | "outcome_removed"
  | "retention_shorter";

export interface Change {
  kind: ChangeKind;
  severity: ChangeSeverity;
  /** The field (or status/outcome) the change is about. */
  id: string;
  message: string;
}

export interface PublishDiff {
  /** True when nothing has been published yet: there's nothing to compare with. */
  firstPublish: boolean;
  changes: Change[];
  /** True if any change is blocked. */
  blocked: boolean;
}

interface Shape {
  field: Field;
  /** The repeating group containing the field, or null. */
  group: string | null;
}

/** Every field that stores data, by ID, with the group it's in. */
function shapes(def: FormDefinition): Map<string, Shape> {
  const out = new Map<string, Shape>();
  for (const page of def.pages) {
    for (const section of page.sections) {
      for (const field of section.fields) {
        if (storesValue(field)) out.set(field.id, { field, group: null });
        if (field.type === "group") {
          for (const child of (field as GroupField).fields) {
            if (storesValue(child)) out.set(child.id, { field: child, group: field.id });
          }
        }
      }
    }
  }
  return out;
}

/** Type changes that keep the stored value's shape (both store one string). */
const COMPATIBLE: ReadonlyArray<readonly [FieldType, FieldType]> = [
  ["text", "long_text"],
  ["single_choice", "dropdown"],
];
function compatible(a: FieldType, b: FieldType): boolean {
  return a === b || COMPATIBLE.some(([x, y]) => (a === x && b === y) || (a === y && b === x));
}

const TYPE_NAMES: Record<FieldType, string> = {
  text: "short text",
  long_text: "long text",
  number: "number",
  email: "email",
  phone: "phone",
  date: "date",
  single_choice: "single choice",
  multi_choice: "multiple choice",
  dropdown: "dropdown",
  checkbox: "checkbox",
  file: "file upload",
  time: "time",
  rating: "rating",
  ranking: "ranking",
  address: "address",
  signature: "signature",
  calculated: "calculated",
  content: "content",
  hidden: "hidden",
  group: "repeating group",
};

const where = (group: string | null) => (group ? `inside the repeating group "${group}"` : "outside any repeating group");
const label = (s: Shape) => ("label" in s.field && s.field.label ? `"${s.field.label}" (${s.field.id})` : s.field.id);

/**
 * Compares a draft with what's been published.
 * @param published every published version's definition, oldest first. Empty before the first publish.
 */
export function diffForPublish(published: readonly FormDefinition[], draft: FormDefinition): PublishDiff {
  const latest = published.at(-1);
  if (!latest) return { firstPublish: true, changes: [], blocked: false };

  const before = shapes(latest);
  const after = shapes(draft);
  const changes: Change[] = [];
  const add = (kind: ChangeKind, severity: ChangeSeverity, id: string, message: string) => changes.push({ kind, severity, id, message });

  // Every shape each ID has ever had, so a field removed in v2 can't come back as a different type in v3.
  const history = new Map<string, { version: number; shape: Shape }>();
  published.forEach((def, i) => {
    for (const [id, shape] of shapes(def)) history.set(id, { version: i + 1, shape });
  });

  for (const [id, next] of after) {
    const prev = before.get(id);
    if (!prev) {
      const old = history.get(id);
      if (old && (!compatible(old.shape.field.type, next.field.type) || old.shape.group !== next.group)) {
        add(
          "id_reused",
          "blocked",
          id,
          `The ID "${id}" was a ${TYPE_NAMES[old.shape.field.type]} field ${where(old.shape.group)} in version ${old.version}. Reusing it for a ${TYPE_NAMES[next.field.type]} field ${where(next.group)} would mix two kinds of answer under one name. Give the new field a new ID.`,
        );
      } else {
        add("field_added", "info", id, `New field ${label(next)}. Responses already saved won't have an answer for it.`);
        if (old) changes.at(-1)!.message += ` Answers saved under this ID in version ${old.version} will show again.`;
      }
      continue;
    }

    if (!compatible(prev.field.type, next.field.type)) {
      add(
        "type_changed",
        "blocked",
        id,
        `${label(next)} changes from ${TYPE_NAMES[prev.field.type]} to ${TYPE_NAMES[next.field.type]}. Saved answers wouldn't fit the new type. Add a new field with a new ID instead, and remove this one.`,
      );
      continue;
    }
    if (prev.group !== next.group) {
      add(
        "group_changed",
        "blocked",
        id,
        `${label(next)} moves from ${where(prev.group)} to ${where(next.group)}. Saved answers are stored differently in and out of a group. Add a new field with a new ID instead, and remove this one.`,
      );
      continue;
    }
    if (prev.field.type !== next.field.type) {
      add("type_changed", "info", id, `${label(next)} changes from ${TYPE_NAMES[prev.field.type]} to ${TYPE_NAMES[next.field.type]}. Saved answers still fit.`);
    }

    if (prev.field.type === "rating" && next.field.type === "rating") {
      const [was, is] = [ratingScale(prev.field), ratingScale(next.field)];
      if (was.min !== is.min || was.max !== is.max) {
        add("scale_changed", "warning", id, `${label(next)} changes from ${was.min}–${was.max} to ${is.min}–${is.max}. Responses already saved keep their score on the old scale, so an average would mix the two.`);
      }
    }

    if (hasOptions(prev.field) && hasOptions(next.field)) {
      const nextValues = new Set(next.field.options.map((o) => o.value));
      const prevValues = new Set(prev.field.options.map((o) => o.value));
      for (const o of prev.field.options) {
        if (!nextValues.has(o.value)) {
          add("option_removed", "warning", id, `${label(next)} loses the option "${o.label}" (${o.value}). Responses that chose it keep that answer.`);
        }
      }
      for (const o of next.field.options) {
        if (!prevValues.has(o.value)) add("option_added", "info", id, `${label(next)} gains the option "${o.label}" (${o.value}).`);
      }
    }

    const wasRequired = "required" in prev.field && prev.field.required === true;
    const isRequired = "required" in next.field && next.field.required === true;
    if (isRequired && !wasRequired) {
      add("now_required", "info", id, `${label(next)} becomes required. Responses already saved may not have an answer.`);
    }

    const prevLabel = "label" in prev.field ? prev.field.label : undefined;
    const nextLabel = "label" in next.field ? next.field.label : undefined;
    if (prevLabel !== nextLabel) {
      add("label_changed", "info", id, `${id} is relabelled from "${prevLabel}" to "${nextLabel}". Exports that use labels as headings will change.`);
    }
  }

  for (const [id, prev] of before) {
    if (!after.has(id)) {
      add("field_removed", "warning", id, `${label(prev)} is removed. Responses already saved keep their answers, and exports still include them.`);
    }
  }

  const nextDocket = draft.settings.docket;
  for (const status of latest.settings.docket.statuses) {
    if (!nextDocket.statuses.includes(status)) {
      add("status_removed", "warning", status, `The stage "${status}" is removed. Responses at that stage stay there until someone moves them.`);
    }
  }
  for (const outcome of latest.settings.docket.outcomes) {
    if (!nextDocket.outcomes.includes(outcome)) {
      add("outcome_removed", "warning", outcome, `The decision "${outcome}" is removed. Responses already decided that way keep it.`);
    }
  }

  // Published versions are read as they were saved, so an old one may not have it.
  const [kept, keeps] = [latest.settings.retention?.deleteAfterDays, draft.settings.retention?.deleteAfterDays];
  if (keeps && (!kept || keeps < kept)) {
    const days = (n: number) => (n === 1 ? "1 day" : `${n} days`);
    add("retention_shorter", "warning", "retention", `Responses will be deleted ${days(keeps)} after they're sent${kept ? `, not ${days(kept)}` : ""}. Those that are already older go within about an hour of publishing, for good.`);
  }

  const order: Record<ChangeSeverity, number> = { blocked: 0, warning: 1, info: 2 };
  changes.sort((a, b) => order[a.severity] - order[b.severity]);
  return { firstPublish: false, changes, blocked: changes.some((c) => c.severity === "blocked") };
}
