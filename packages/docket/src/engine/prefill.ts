import type { FormDefinition } from "../schema/form";
import { canPrefill, isLocked, type Field, type PrefillableField } from "../schema/fields";
import { indexForm } from "../schema/structure";
import { accepted } from "./check";
import { answerValue, type PreparedForm } from "./evaluate";
import { hiddenValue } from "./text";

/** The query parameter that carries signed answers. */
export const SIGNED_PARAM = "p";

/** What signed answers look like: the answers, a full stop and the signature. */
export const SIGNED_SHAPE = /^([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/;

type Params = Readonly<Record<string, string | string[] | undefined>>;

/** Where answers to begin with can come from. */
export interface PrefillSources {
  /** The link's query parameters. Anyone can change them. */
  params?: Params | undefined;
  /** Answers by field ID, from a link whose signature has been checked. */
  signed?: Readonly<Record<string, unknown>> | null | undefined;
  /** Whoever is signed in here, if anyone. */
  user?: { email: string; name: string } | null | undefined;
}

/** The questions a link or an account can fill in, in order. Those in repeating groups can't be: which row would it be? */
function fillable(def: FormDefinition): PrefillableField[] {
  return [...indexForm(def).fields.values()].flatMap(({ field, group }) => (!group && canPrefill(field) && (field.type === "hidden" || field.prefill) ? [field] : []));
}

/** The query parameter a field reads, if any. Locked fields only listen to signed links. */
export function paramOf(field: Field): string | null {
  if (!canPrefill(field) || isLocked(field)) return null;
  return field.prefill?.param ?? (field.type === "hidden" ? field.id : null);
}

/** The questions someone can make a link for. */
export const linkable = (def: FormDefinition): PrefillableField[] => fillable(def).filter((f) => isLocked(f) || paramOf(f) !== null);

/** Every parameter the form reads. They're taken out of the address bar once the form has them. */
export const prefillParams = (def: FormDefinition): string[] => [...new Set([SIGNED_PARAM, ...fillable(def).flatMap((f) => paramOf(f) ?? [])])];

/** A value from a link, where everything is text, as the field stores it. Undefined if it can't be one. */
function convert(field: PrefillableField, given: unknown): unknown {
  const one = Array.isArray(given) && field.type !== "multi_choice" ? (given as unknown[])[0] : given;
  const text = typeof one === "string" ? one.trim() : typeof one === "number" ? String(one) : "";
  switch (field.type) {
    case "number":
    case "rating":
      return /^-?\d+(?:\.\d+)?$/.test(text) ? Number(text) : undefined;
    case "checkbox":
      return one === true || text === "true" ? true : one === false || text === "false" ? false : undefined;
    case "multi_choice": {
      // `?likes=a,b` or `?likes=a&likes=b`. An option's value never has a comma in it.
      const picked = (Array.isArray(one) ? (one as unknown[]) : [text]).flatMap((v) => (typeof v === "string" ? v.split(",") : [])).map((v) => v.trim()).filter(Boolean);
      return picked.length ? [...new Set(picked)] : undefined;
    }
    case "hidden":
      return hiddenValue(text) ?? undefined;
    default:
      return text || undefined;
  }
}

/**
 * Answers to begin with. A signed link counts before a plain one, and that before the
 * person's account: the first with an answer the field accepts. What it doesn't is left
 * out without a word, as the respondent didn't write it.
 */
export function prefillAnswers(form: Pick<PreparedForm, "definition">, sources: PrefillSources, { today }: { today: string }): Record<string, unknown> {
  const own = (from: Readonly<Record<string, unknown>> | null | undefined, key: string | null | undefined) => (from && key && Object.hasOwn(from, key) ? from[key] : undefined);
  // The signed part of a link is never an answer itself, even if a field was set up to read
  // that parameter, and even if its signature doesn't hold, as when the key's been replaced.
  const plain = [own(sources.params, SIGNED_PARAM)].flat()[0];
  const taken = Boolean(sources.signed) || (typeof plain === "string" && SIGNED_SHAPE.test(plain));
  const out: Record<string, unknown> = {};
  for (const field of fillable(form.definition)) {
    const param = paramOf(field);
    const about = field.type !== "hidden" && !isLocked(field) ? field.prefill?.user : undefined;
    const offers = [
      own(sources.signed, field.id),
      taken && param === SIGNED_PARAM ? undefined : own(sources.params, param),
      about && sources.user?.[about],
    ];
    const value = offers.map((v) => convert(field, v)).find((v) => v !== undefined && accepted(field, v, answerValue(field, v), today));
    if (value !== undefined) out[field.id] = value;
  }
  return out;
}

/** Just the answers a signed link fixes. */
export function lockedAnswers(form: PreparedForm, signed: PrefillSources["signed"], options: { today: string }): Record<string, unknown> {
  const all = prefillAnswers(form, { signed }, options);
  return Object.fromEntries(Object.entries(all).filter(([id]) => isLocked(form.index.fields.get(id)!.field)));
}

/**
 * The answers with every locked question's replaced by what was signed, or taken out if
 * nothing was. Whatever the browser sent for one never counts, so changing the page or
 * the request, or leaving the signature out, gets nobody a different answer.
 */
export function withLocked(form: PreparedForm, answers: unknown, locked: Readonly<Record<string, unknown>>): Record<string, unknown> {
  const out = typeof answers === "object" && answers !== null && !Array.isArray(answers) ? { ...(answers as Record<string, unknown>) } : {};
  for (const { field, group } of form.index.fields.values()) {
    if (group || !isLocked(field)) continue;
    delete out[field.id];
    if (Object.hasOwn(locked, field.id)) out[field.id] = locked[field.id];
  }
  return out;
}

/**
 * Which of these answers the respondent didn't give themselves. For questions they can
 * see and change, only their browser knows (`claimed`), so that part is a hint, not proof.
 */
export function prefilledFields(def: FormDefinition, data: Readonly<Record<string, unknown>>, claimed?: unknown): string[] {
  const said = new Set<unknown>(Array.isArray(claimed) ? claimed : []);
  return fillable(def).flatMap((f) => (data[f.id] !== undefined && (f.type === "hidden" || isLocked(f) || said.has(f.id)) ? [f.id] : []));
}
