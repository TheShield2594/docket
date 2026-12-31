/**
 * Builder edits as pure functions: each takes a form definition and returns a
 * new one, leaving the input untouched, so undo/redo is just keeping old copies.
 *
 * Fields are found by ID (IDs are unique across the whole form). Edits may leave
 * the definition temporarily invalid (an empty label while typing); the builder
 * shows validation problems and the server refuses to publish until they're fixed.
 */
import type { Field, FieldType, LeafField } from "../../schema/fields";
import type { FormDefinition, Page, Section } from "../../schema/form";
import { ID_PATTERN } from "../../schema/ids";

export type Def = FormDefinition;
/** A field-shaped patch. `undefined` removes the property. */
export type Patch = Record<string, unknown>;

export class BuilderError extends Error {
  override name = "BuilderError";
}

export interface FieldLocation {
  pageIndex: number;
  sectionIndex: number;
  /** Set for a field inside a repeating group: the group's index in the section. */
  groupIndex: number | null;
  index: number;
}

const clone = <T>(v: T): T => structuredClone(v);

/** Every page, section and field ID in the form. */
export function allIds(def: Def): Set<string> {
  const ids = new Set<string>();
  for (const p of def.pages) {
    ids.add(p.id);
    for (const s of p.sections) {
      ids.add(s.id);
      for (const f of s.fields) {
        ids.add(f.id);
        if (f.type === "group") for (const c of f.fields) ids.add(c.id);
      }
    }
  }
  return ids;
}

/** `base`, or `base_2`, `base_3`… whichever isn't taken. */
export function uniqueId(def: Def, base: string, taken: Set<string> = allIds(def)): string {
  const clean = base.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^[^a-z]+/, "").replace(/_+$/, "").slice(0, 56) || "field";
  if (!taken.has(clean)) return clean;
  for (let n = 2; ; n++) if (!taken.has(`${clean}_${n}`)) return `${clean}_${n}`;
}

export function locateField(def: Def, id: string): FieldLocation | null {
  for (const [pageIndex, p] of def.pages.entries()) {
    for (const [sectionIndex, s] of p.sections.entries()) {
      for (const [index, f] of s.fields.entries()) {
        if (f.id === id) return { pageIndex, sectionIndex, groupIndex: null, index };
        if (f.type === "group") {
          const child = f.fields.findIndex((c) => c.id === id);
          if (child >= 0) return { pageIndex, sectionIndex, groupIndex: index, index: child };
        }
      }
    }
  }
  return null;
}

export function findField(def: Def, id: string): Field | null {
  const loc = locateField(def, id);
  return loc ? container(def, loc)[loc.index]! : null;
}

function container(def: Def, loc: FieldLocation): Field[] {
  const section = def.pages[loc.pageIndex]!.sections[loc.sectionIndex]!;
  if (loc.groupIndex === null) return section.fields;
  return (section.fields[loc.groupIndex] as Extract<Field, { type: "group" }>).fields as Field[];
}

function mustLocate(def: Def, id: string): FieldLocation {
  const loc = locateField(def, id);
  if (!loc) throw new BuilderError(`There's no question with ID "${id}".`);
  return loc;
}

function locateSection(def: Def, id: string): { pageIndex: number; sectionIndex: number } {
  for (const [pageIndex, p] of def.pages.entries()) {
    const sectionIndex = p.sections.findIndex((s) => s.id === id);
    if (sectionIndex >= 0) return { pageIndex, sectionIndex };
  }
  throw new BuilderError(`There's no section with ID "${id}".`);
}

function pageIndexOf(def: Def, id: string): number {
  const i = def.pages.findIndex((p) => p.id === id);
  if (i < 0) throw new BuilderError(`There's no page with ID "${id}".`);
  return i;
}

const move = <T>(list: T[], from: number, to: number) => {
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item!);
};

const option = (n: number) => ({ value: `option_${n}`, label: `Option ${n}` });

/** A new field of the given type with sensible starting values. */
export function newField(type: FieldType, id: string): Field {
  const label = "Untitled question";
  switch (type) {
    case "single_choice":
    case "multi_choice":
    case "dropdown":
    case "ranking":
      return { id, type, label, options: [option(1), option(2)] } as Field;
    case "calculated":
      return { id, type, label: "Calculated value", expr: "0" };
    case "content":
      return { id, type, body: "Add some guidance here." };
    case "group":
      return { id, type, label: "Repeating group", fields: [{ id: `${id}_item`, type: "text", label: "Untitled question" }] };
    case "checkbox":
      return { id, type, label: "Untitled checkbox" };
    case "hidden":
      return { id, type, label: "Hidden field" };
    default:
      return { id, type, label } as Field;
  }
}

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  text: "Short text",
  long_text: "Long text",
  number: "Number",
  email: "Email",
  phone: "Phone",
  date: "Date",
  single_choice: "Choose one",
  multi_choice: "Choose several",
  dropdown: "Dropdown",
  checkbox: "Checkbox",
  file: "File upload",
  time: "Time",
  rating: "Rating or score",
  ranking: "Put in order",
  address: "Address",
  signature: "Signature",
  calculated: "Calculated",
  content: "Text block (no answer)",
  hidden: "Hidden (from the link)",
  group: "Repeating group",
};

/** Types that can't go inside a repeating group. */
const HIDDEN_IN_GROUP = "A hidden field can't go in a repeating group: the link fills it in once.";
const topOnly = (type: FieldType) => type === "group" || type === "hidden";
export const typesFor = (types: readonly FieldType[], inGroup: boolean): FieldType[] => types.filter((t) => !inGroup || !topOnly(t));

/** Adds a field to a section, or inside a repeating group when `groupId` is given. Returns the new field's ID. */
export function addField(def: Def, sectionId: string, type: FieldType, opts: { groupId?: string; index?: number } = {}): { def: Def; id: string } {
  const next = clone(def);
  const taken = allIds(next);
  let list: Field[];
  if (opts.groupId) {
    if (type === "group") throw new BuilderError("A repeating group can't contain another repeating group.");
    if (type === "hidden") throw new BuilderError(HIDDEN_IN_GROUP);
    const loc = mustLocate(next, opts.groupId);
    const group = container(next, loc)[loc.index]!;
    if (group.type !== "group") throw new BuilderError(`"${opts.groupId}" isn't a repeating group.`);
    list = group.fields as Field[];
  } else {
    const { pageIndex, sectionIndex } = locateSection(next, sectionId);
    list = next.pages[pageIndex]!.sections[sectionIndex]!.fields;
  }
  const id = uniqueId(next, type === "group" ? "group" : type === "content" ? "note" : "question", taken);
  const field = newField(type, id);
  if (field.type === "group") field.fields[0]!.id = uniqueId(next, `${id}_item`, new Set([...taken, id]));
  list.splice(opts.index ?? list.length, 0, field);
  return { def: next, id };
}

/** Changes a field's properties. `type` and `id` have their own functions. */
export function updateField(def: Def, id: string, patch: Patch): Def {
  if ("id" in patch || "type" in patch) throw new BuilderError("Use renameField or changeFieldType to change a field's ID or type.");
  const next = clone(def);
  const loc = mustLocate(next, id);
  const list = container(next, loc);
  const field = { ...list[loc.index]! } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === "") delete field[k];
    else field[k] = v;
  }
  list[loc.index] = field as Field;
  return next;
}

/**
 * Gives a field a new ID (the name its answers are stored under). References to
 * it in logic aren't rewritten; validation points them out. The builder only
 * offers this for fields no published version has used.
 */
export function renameField(def: Def, id: string, newId: string): Def {
  if (id === newId) return def;
  if (!ID_PATTERN.test(newId)) throw new BuilderError("IDs use lowercase letters, digits and underscores, starting with a letter.");
  if (allIds(def).has(newId)) throw new BuilderError(`"${newId}" is already used in this form.`);
  const next = clone(def);
  const loc = mustLocate(next, id);
  const list = container(next, loc);
  list[loc.index] = { ...list[loc.index]!, id: newId } as Field;
  return next;
}

/**
 * Switches a field to another type, keeping what both types share (label,
 * description, logic, required) and dropping the rest.
 */
export function changeFieldType(def: Def, id: string, type: FieldType): Def {
  const next = clone(def);
  const loc = mustLocate(next, id);
  const list = container(next, loc);
  const old = list[loc.index]! as Record<string, unknown>;
  if (old.type === type) return def;
  if (type === "group" && loc.groupIndex !== null) throw new BuilderError("A repeating group can't contain another repeating group.");
  if (type === "hidden" && loc.groupIndex !== null) throw new BuilderError(HIDDEN_IN_GROUP);
  if (old.type === "group") throw new BuilderError("A repeating group can't be changed to another type. Remove it and add a new question.");
  const fresh = newField(type, id) as Record<string, unknown>;
  const shared =
    type === "hidden" ? ["label"] : type === "content" ? ["label", "visibleIf", "width"] : type === "calculated" ? ["label", "description", "visibleIf", "width"] : ["label", "description", "visibleIf", "width", "required", "requiredIf", "validations"];
  for (const key of shared) if (old[key] !== undefined) fresh[key] = old[key];
  if ("options" in old && "options" in fresh) fresh.options = old.options;
  list[loc.index] = fresh as Field;
  return next;
}

export function removeField(def: Def, id: string): Def {
  const next = clone(def);
  const loc = mustLocate(next, id);
  const list = container(next, loc);
  if (loc.groupIndex !== null && list.length === 1) throw new BuilderError("A repeating group needs at least one question. Remove the group instead.");
  list.splice(loc.index, 1);
  return next;
}

/** Copies a field (and a group's questions) just below itself, with new IDs. Returns the copy's ID. */
export function duplicateField(def: Def, id: string): { def: Def; id: string } {
  const next = clone(def);
  const loc = mustLocate(next, id);
  const list = container(next, loc);
  const copy = clone(list[loc.index]!);
  const taken = allIds(next);
  copy.id = uniqueId(next, `${id}_copy`, taken);
  taken.add(copy.id);
  if (copy.type === "group") {
    for (const c of copy.fields) {
      c.id = uniqueId(next, `${c.id}_copy`, taken);
      taken.add(c.id);
    }
  }
  list.splice(loc.index + 1, 0, copy);
  return { def: next, id: copy.id };
}

/**
 * Moves a field up (-1) or down (+1). At the edge of a section it moves into
 * the neighbouring section, so keyboard users can move a question anywhere.
 * Questions inside a group stay in their group.
 */
export function moveField(def: Def, id: string, delta: -1 | 1): Def {
  const next = clone(def);
  const loc = mustLocate(next, id);
  const list = container(next, loc);
  const to = loc.index + delta;
  if (to >= 0 && to < list.length) {
    move(list, loc.index, to);
    return next;
  }
  if (loc.groupIndex !== null) return def;
  const sections = next.pages.flatMap((p) => p.sections);
  const flat = next.pages.slice(0, loc.pageIndex).reduce((n, p) => n + p.sections.length, 0) + loc.sectionIndex;
  const target = sections[flat + delta];
  if (!target) return def;
  const [field] = list.splice(loc.index, 1);
  if (delta < 0) target.fields.push(field!);
  else target.fields.unshift(field!);
  return next;
}

/** Drag and drop: puts a top-level field before the field now at `index` in a section (or at the end). Group questions can only move within their group. */
export function moveFieldTo(def: Def, id: string, sectionId: string, index: number): Def {
  const next = clone(def);
  const loc = mustLocate(next, id);
  if (loc.groupIndex !== null) throw new BuilderError("Questions inside a repeating group stay in that group.");
  const list = container(next, loc);
  const [field] = list.splice(loc.index, 1);
  const { pageIndex, sectionIndex } = locateSection(next, sectionId);
  const target = next.pages[pageIndex]!.sections[sectionIndex]!.fields;
  // `index` counts the list as it was shown, with the field still in it.
  const sameList = target === list && loc.index < index;
  target.splice(Math.max(0, Math.min(sameList ? index - 1 : index, target.length)), 0, field!);
  return next;
}

export function addPage(def: Def, afterPageId?: string): { def: Def; id: string } {
  const next = clone(def);
  const taken = allIds(next);
  const id = uniqueId(next, `page_${next.pages.length + 1}`, taken);
  taken.add(id);
  const page: Page = { id, title: `Page ${next.pages.length + 1}`, sections: [{ id: uniqueId(next, `section_${id}`, taken), fields: [] }] };
  const at = afterPageId ? pageIndexOf(next, afterPageId) + 1 : next.pages.length;
  next.pages.splice(at, 0, page);
  return { def: next, id };
}

export function updatePage(def: Def, id: string, patch: Patch): Def {
  const next = clone(def);
  const i = pageIndexOf(next, id);
  next.pages[i] = applyPatch(next.pages[i]!, patch);
  return next;
}

export function removePage(def: Def, id: string): Def {
  if (def.pages.length === 1) throw new BuilderError("A form needs at least one page.");
  const next = clone(def);
  next.pages.splice(pageIndexOf(next, id), 1);
  return next;
}

export function movePage(def: Def, id: string, delta: -1 | 1): Def {
  const i = pageIndexOf(def, id);
  if (i + delta < 0 || i + delta >= def.pages.length) return def;
  const next = clone(def);
  move(next.pages, i, i + delta);
  return next;
}

export function addSection(def: Def, pageId: string): { def: Def; id: string } {
  const next = clone(def);
  const page = next.pages[pageIndexOf(next, pageId)]!;
  const id = uniqueId(next, `section_${page.sections.length + 1}`);
  page.sections.push({ id, title: "New section", fields: [] });
  return { def: next, id };
}

export function updateSection(def: Def, id: string, patch: Patch): Def {
  const next = clone(def);
  const { pageIndex, sectionIndex } = locateSection(next, id);
  const page = next.pages[pageIndex]!;
  page.sections[sectionIndex] = applyPatch(page.sections[sectionIndex]!, patch);
  return next;
}

export function removeSection(def: Def, id: string): Def {
  const { pageIndex, sectionIndex } = locateSection(def, id);
  if (def.pages[pageIndex]!.sections.length === 1) throw new BuilderError("A page needs at least one section. Remove the page instead.");
  const next = clone(def);
  next.pages[pageIndex]!.sections.splice(sectionIndex, 1);
  return next;
}

export function moveSection(def: Def, id: string, delta: -1 | 1): Def {
  const { pageIndex, sectionIndex } = locateSection(def, id);
  const sections = def.pages[pageIndex]!.sections;
  if (sectionIndex + delta < 0 || sectionIndex + delta >= sections.length) return def;
  const next = clone(def);
  move(next.pages[pageIndex]!.sections, sectionIndex, sectionIndex + delta);
  return next;
}

/** Title and description. */
export function updateForm(def: Def, patch: { title?: string; description?: string | undefined }): Def {
  const next = clone(def);
  if (patch.title !== undefined) next.title = patch.title;
  if ("description" in patch) {
    if (patch.description) next.description = patch.description;
    else delete next.description;
  }
  return next;
}

/** Merges into one block of settings, e.g. `updateSettings(def, "receipt", { enabled: true })`. */
export function updateSettings<K extends Exclude<keyof Def["settings"], "timezone">>(def: Def, key: K, patch: Partial<Def["settings"][K]>): Def {
  const next = clone(def);
  next.settings[key] = { ...next.settings[key], ...patch };
  return next;
}

/** Sets or clears the form's time zone. */
export function setTimezone(def: Def, timezone: string | undefined): Def {
  const next = clone(def);
  if (timezone) next.settings.timezone = timezone;
  else delete next.settings.timezone;
  return next;
}

export function updateTheme(def: Def, patch: { colors?: Partial<Def["theme"]["colors"]>; font?: string; radius?: Def["theme"]["radius"]; logo?: Def["theme"]["logo"] }): Def {
  const next = clone(def);
  const { colors, ...rest } = patch;
  next.theme = { ...next.theme, ...rest, colors: { ...next.theme.colors, ...colors } };
  if (!next.theme.logo) delete next.theme.logo;
  return next;
}

function applyPatch<T extends Page | Section>(target: T, patch: Patch): T {
  if ("id" in patch) throw new BuilderError("Page and section IDs can't be changed here.");
  const out = { ...target } as Record<string, unknown>;
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined || v === "") delete out[k];
    else out[k] = v;
  }
  return out as T;
}

export type { LeafField };

export type Person = Def["settings"]["participants"][number];

const withPeople = (def: Def, participants: Person[]): Def => ({ ...def, settings: { ...def.settings, participants } });
const personId = (people: readonly Person[]): string => {
  for (let n = people.length + 1; ; n++) if (!people.some((p) => p.id === `person_${n}`)) return `person_${n}`;
};
const newPerson = (people: readonly Person[], sections: string[] = []): Person => {
  const id = personId(people);
  return { id, label: `Person ${id.slice(7)}`, sections, seesEarlier: false };
};

/** Splits the form between two people, the second with the last section, or puts it back to one. */
export function setSeveral(def: Def, on: boolean): Def {
  if (!on) return withPeople(def, []);
  const all = def.pages.flatMap((p) => p.sections.map((s) => s.id));
  const first = newPerson([], all.length > 1 ? all.slice(0, -1) : all);
  return withPeople(def, [first, newPerson([first], all.length > 1 ? all.slice(-1) : [])]);
}
export const addPerson = (def: Def): Def => withPeople(def, [...def.settings.participants, newPerson(def.settings.participants)]);
export const updatePerson = (def: Def, i: number, patch: Partial<Person>): Def =>
  withPeople(def, def.settings.participants.map((p, at) => (at === i ? (Object.fromEntries(Object.entries({ ...p, ...patch }).filter(([, v]) => v !== undefined)) as Person) : p)));
export function movePerson(def: Def, i: number, delta: -1 | 1): Def {
  const people = [...def.settings.participants];
  if (!people[i + delta]) return def;
  move(people, i, i + delta);
  return withPeople(def, people);
}
/** What they filled in goes to whoever is before them, or after the first. */
export function removePerson(def: Def, i: number): Def {
  const people = def.settings.participants;
  if (people.length <= 2) throw new BuilderError("With one person left, turn this off instead.");
  const heir = people[i ? i - 1 : 1]!;
  return withPeople(def, people.flatMap((p, at) => (at === i ? [] : [p === heir ? { ...p, sections: [...p.sections, ...people[i]!.sections] } : p])));
}
export const giveSection = (def: Def, sectionId: string, id: string): Def =>
  withPeople(def, def.settings.participants.map((p) => ({ ...p, sections: p.id === id ? [...p.sections.filter((s) => s !== sectionId), sectionId] : p.sections.filter((s) => s !== sectionId) })));

/** After any edit: forgets sections that have gone, and gives a new one to whoever fills in the one before it. */
export function tidyPeople(def: Def): Def {
  const people = def.settings.participants;
  if (!people?.length) return def;
  const all = def.pages.flatMap((p) => p.sections.map((s) => s.id));
  let next = people.some((p) => p.sections.some((s) => !all.includes(s))) ? withPeople(def, people.map((p) => ({ ...p, sections: p.sections.filter((s) => all.includes(s)) }))) : def;
  all.forEach((id, i) => {
    const filler = (s: string | undefined) => next.settings.participants.find((p) => p.sections.includes(s!));
    if (!filler(id)) next = giveSection(next, id, (filler(all[i - 1]) ?? next.settings.participants[0]!).id);
  });
  return next;
}
