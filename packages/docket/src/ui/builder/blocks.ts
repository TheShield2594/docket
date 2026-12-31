/** Putting a saved section into a form: new IDs where the form has them already, and logic that follows. */
import { indexForm } from "../../schema/structure";
import { formDefinitionSchema, type FormDefinition, type Section } from "../../schema/form";
import { expressionSites } from "../../logic/analyze";
import { tokenize } from "../../logic/parser";
import { allIds, BuilderError, uniqueId, type Def } from "./ops";

/** A form with nothing in it but one section, for looking at the section on its own. */
export const asForm = (section: Section, title = "Block"): FormDefinition => formDefinitionSchema.parse({ schemaVersion: 1, title, pages: [{ id: "block_page", sections: [section] }] });

/** Every name in logic is a question's ID, unless it's a function, which has a bracket after it. */
function renameIn(source: string, to: ReadonlyMap<string, string>): string {
  let tokens;
  try {
    tokens = tokenize(source);
  } catch {
    return source; // Can't be read, so it's left for whoever wrote it to put right.
  }
  let out = source;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const t = tokens[i]!;
    const id = t.type === "name" && tokens[i + 1]?.value !== "(" ? to.get(t.value) : undefined;
    if (id) out = out.slice(0, t.start) + id + out.slice(t.end);
  }
  return out;
}

export interface Inserted {
  def: Def;
  /** The new section. */
  id: string;
  /** Questions that got another ID, as the form had theirs already. */
  renamed: { from: string; to: string }[];
}

/** Copies a section to the end of a page, or below another section of it. */
export function insertSection(def: Def, block: Section, at: { pageId: string; afterId?: string | undefined }): Inserted {
  const next = structuredClone(def);
  const page = next.pages.find((p) => p.id === at.pageId);
  if (!page) throw new BuilderError(`There's no page with ID "${at.pageId}".`);
  const copy = asForm(structuredClone(block));
  const section = copy.pages[0]!.sections[0]!;

  const had = allIds(next);
  const own = allIds(copy);
  const taken = new Set([...had, ...own]);
  const to = new Map<string, string>();
  for (const id of own) {
    if (!had.has(id)) continue;
    const fresh = uniqueId(next, id, taken);
    taken.add(fresh);
    to.set(id, fresh);
  }

  // Later ones first, so that the places of earlier ones in the same text stay right.
  for (const site of to.size ? expressionSites(copy).reverse() : []) {
    const key = site.path.at(-1)!;
    const holder = site.path.slice(0, -1).reduce<Record<string | number, unknown>>((o, k) => o[k] as Record<string | number, unknown>, copy as unknown as Record<string, unknown>);
    const text = holder[key] as string;
    holder[key] = text.slice(0, site.offset) + renameIn(site.source, to) + text.slice(site.offset + site.source.length);
  }
  const renamed: Inserted["renamed"] = [];
  const rename = (f: { id: string }) => {
    const id = to.get(f.id);
    if (!id) return;
    renamed.push({ from: f.id, to: id });
    f.id = id;
  };
  for (const f of section.fields) {
    rename(f);
    if (f.type === "group") f.fields.forEach(rename);
  }
  section.id = to.get(section.id) ?? section.id;

  const below = page.sections.findIndex((s) => s.id === at.afterId);
  page.sections.splice(below < 0 ? page.sections.length : below + 1, 0, section);
  return { def: next, id: section.id, renamed };
}

/** Questions a section's logic refers to that aren't in it. A form it goes into has to have them. */
export function missingFrom(section: Section): string[] {
  const def = asForm(section);
  const { fields } = indexForm(def);
  const out = new Set<string>();
  for (const site of expressionSites(def)) {
    let tokens;
    try {
      tokens = tokenize(site.source);
    } catch {
      continue;
    }
    tokens.forEach((t, i) => {
      if (t.type === "name" && t.value !== "$index" && tokens[i + 1]?.value !== "(" && !fields.has(t.value)) out.add(t.value);
    });
  }
  return [...out];
}

