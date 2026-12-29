/** Fields of a team's own, tags, and ways of looking at contacts and companies. Pure: shared by the server and the browser. */
import { CONTACT_STAGES, type ContactStage } from "./model";

/** What has fields, views and tags of its own. */
export const CRM_KINDS = ["contact", "company"] as const;
export type CrmKind = (typeof CRM_KINDS)[number];
export const isCrmKind = (v: unknown): v is CrmKind => (CRM_KINDS as readonly unknown[]).includes(v);

export const CRM_FIELD_TYPES = { text: "Text", number: "Number", date: "Date", choice: "One choice", check: "Checkbox", url: "Web address" } as const;
export type CrmFieldType = keyof typeof CRM_FIELD_TYPES;
export const isCrmFieldType = (v: string): v is CrmFieldType => Object.hasOwn(CRM_FIELD_TYPES, v);

export const CRM_LIMITS = { fields: 30, choices: 50, tags: 20, tag: 40, views: 50, methods: 10, links: 10, rows: 5000, import: 5_000_000, several: 500 } as const;

export interface CrmField {
  id: string;
  name: string;
  type: CrmFieldType;
  /** For one choice, what there is to choose from. */
  options: string[];
}
/** By field ID. An empty one isn't there at all. */
export type CrmData = Record<string, string | number | boolean>;

export const isDay = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`)) && new Date(`${v}T00:00:00Z`).toISOString().startsWith(v);

/** A web address someone can follow, or null. Only http and https, so nothing in one can run. */
export function webAddress(text: string): string | null {
  const t = text.trim();
  if (!t || t.length > 500) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) && !/^[^/:]+\.[^/:]+:\d+/.test(t) ? t : `https://${t}`);
    return (url.protocol === "https:" || url.protocol === "http:") && url.hostname.includes(".") && !url.username ? url.href : null;
  } catch {
    return null;
  }
}

/** What two web addresses have to have alike to be the same. Case matters after the site's name. */
export const linkKey = (link: string): string => webAddress(link) ?? link.toLowerCase();

/** What someone typed as this field's value. `value` is undefined when it's empty. */
export function readCrmValue(field: CrmField, typed: string): { value: string | number | boolean | undefined } | { problem: string } {
  const text = typed.trim();
  if (field.type === "check") return { value: /^(?:on|yes|true|1|x|y)$/i.test(text) || undefined };
  if (!text) return { value: undefined };
  switch (field.type) {
    case "number": {
      const n = Number(text.replace(/(?<=\d)[\s,_](?=\d{3}(?:\D|$))/g, ""));
      return Number.isFinite(n) ? { value: n } : { problem: `“${text.slice(0, 40)}” isn't a number.` };
    }
    case "date":
      return isDay(text) ? { value: text } : { problem: `“${text.slice(0, 40)}” isn't a date like 2027-03-31.` };
    case "choice": {
      const found = field.options.find((o) => o.toLowerCase() === text.toLowerCase());
      return found ? { value: found } : { problem: `“${text.slice(0, 40)}” isn't one of the choices.` };
    }
    case "url": {
      const url = webAddress(text);
      return url ? { value: url } : { problem: `“${text.slice(0, 40)}” isn't a web address.` };
    }
    default:
      return text.length > 2000 ? { problem: "That's too long (2,000 characters at most)." } : { value: text };
  }
}
export const crmValueText = (v: string | number | boolean | undefined): string => (v === undefined ? "" : v === true ? "Yes" : v === false ? "" : String(v));

/** Tags as they're kept: trimmed, each once whatever its capitals, and written as `known` ones already are. */
export function cleanTags(tags: readonly string[], known: readonly string[] = []): string[] {
  const out = new Map<string, string>();
  const spelt = new Map(known.map((k) => [k.toLowerCase(), k]));
  for (const t of tags) {
    const name = t.replace(/[\s,;]+/g, " ").trim();
    const key = name.toLowerCase();
    if (name && !out.has(key)) out.set(key, spelt.get(key) ?? name);
  }
  return [...out.values()];
}
export const splitTags = (text: string): string[] => text.split(/[,;\n]/).map((t) => t.trim()).filter(Boolean);
export const hasTag = (tags: readonly string[], tag: string): boolean => tags.some((t) => t.toLowerCase() === tag.toLowerCase());

export const CRM_SORTS = { name: "Name", company: "Company", updated: "Last changed", added: "Added", followUp: "Follow-up" } as const;
export const FOLLOW_UPS = { due: "Due", set: "Any date", none: "No date" } as const;
export type FollowUpFilter = keyof typeof FOLLOW_UPS;

/** A way of looking at contacts or companies. All of it fits in an address. */
export interface CrmView {
  q?: string | undefined;
  stage?: ContactStage | undefined;
  tag?: string | undefined;
  /** `me`, `none` or a person's ID. */
  owner?: string | undefined;
  followUp?: FollowUpFilter | undefined;
  /** What fields of the team's own have to be, by ID. */
  fields: Record<string, string>;
  /** One of `CRM_SORTS`, or a field's ID. */
  sort: string;
  desc: boolean;
}
type Loose = Record<string, unknown>;
const word = (v: unknown, max = 200): string | undefined => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);

/** Only what makes sense, whatever it was read from. */
export function cleanCrmView(input: unknown): CrmView {
  const v = (input && typeof input === "object" ? input : {}) as Loose;
  const fields = v.fields && typeof v.fields === "object" ? (v.fields as Loose) : {};
  const followUp = word(v.followUp);
  return {
    q: word(v.q),
    stage: CONTACT_STAGES.find((s) => s === v.stage),
    tag: word(v.tag, CRM_LIMITS.tag),
    owner: word(v.owner),
    followUp: followUp && Object.hasOwn(FOLLOW_UPS, followUp) ? (followUp as FollowUpFilter) : undefined,
    fields: Object.fromEntries(Object.entries(fields).flatMap(([k, x]) => (/^\w{1,64}$/.test(k) && word(x) ? [[k, word(x)!]] : [])).slice(0, CRM_LIMITS.fields)),
    sort: word(v.sort, 64) ?? "name",
    desc: v.desc === true,
  };
}
const PARAMS = { q: "q", stage: "stage", tag: "tag", owner: "owner", followUp: "follow" } as const;
export function crmViewFrom(params: Record<string, string | string[] | undefined>): CrmView {
  const get = (k: string) => [params[k]].flat()[0];
  const sort = get("sort") ?? "";
  return cleanCrmView({
    ...Object.fromEntries(Object.entries(PARAMS).map(([k, p]) => [k, get(p)])),
    fields: Object.fromEntries(Object.keys(params).flatMap((k) => (k.startsWith("f.") ? [[k.slice(2), get(k)]] : []))),
    sort: sort.replace(/^-/, ""),
    desc: sort.startsWith("-"),
  });
}
export function crmViewQuery(view: CrmView, viewId?: string | null): URLSearchParams {
  const q = new URLSearchParams();
  if (viewId) q.set("view", viewId);
  for (const [k, p] of Object.entries(PARAMS)) {
    const v = view[k as keyof typeof PARAMS];
    if (v) q.set(p, v);
  }
  for (const [id, v] of Object.entries(view.fields)) q.set(`f.${id}`, v);
  if (view.sort !== "name" || view.desc) q.set("sort", `${view.desc ? "-" : ""}${view.sort}`);
  return q;
}
export const sameCrmView = (a: CrmView, b: CrmView): boolean => {
  const key = (v: CrmView) => [...crmViewQuery(cleanCrmView(v))].map((p) => JSON.stringify(p)).sort().join();
  return key(a) === key(b);
};
/** Whether anything is left out. */
export const isNarrowed = (v: CrmView): boolean => !!(v.q || v.stage || v.tag || v.owner || v.followUp || Object.keys(v.fields).length);

/** What a view looks at. */
export interface CrmRecord {
  name: string;
  company?: string | undefined;
  stage: ContactStage;
  tags: string[];
  ownerId: string | null;
  followUpOn: string | null;
  custom: CrmData;
  createdAt: Date;
  updatedAt: Date;
}

/** Whether a view shows something. Words to search for aren't looked at: the server does that. */
export function fitsCrmView(r: CrmRecord, v: CrmView, fields: readonly CrmField[], who: { me: string; today: string }): boolean {
  if (v.stage && r.stage !== v.stage) return false;
  if (v.tag && !hasTag(r.tags, v.tag)) return false;
  if (v.owner && r.ownerId !== (v.owner === "me" ? who.me : v.owner === "none" ? null : v.owner)) return false;
  if (v.followUp === "none" && r.followUpOn) return false;
  if (v.followUp === "set" && !r.followUpOn) return false;
  if (v.followUp === "due" && !(r.followUpOn && r.followUpOn <= who.today)) return false;
  return fields.every((f) => {
    const wanted = v.fields[f.id];
    if (wanted === undefined) return true;
    const has = r.custom[f.id];
    if (f.type === "check") return (has === true) === (wanted === "yes");
    if (has === undefined) return false;
    if (f.type === "number") return Number(wanted) === has;
    if (f.type === "text" || f.type === "url") return String(has).toLowerCase().includes(wanted.toLowerCase());
    return String(has).toLowerCase() === wanted.toLowerCase();
  });
}

const inOrder = new Intl.Collator("en", { sensitivity: "base", numeric: true });
/** In a view's order. Empty ones come last either way, and ties go by name. */
export function sortCrm<T extends CrmRecord>(rows: readonly T[], v: Pick<CrmView, "sort" | "desc">, fields: readonly CrmField[]): T[] {
  const field = fields.find((f) => f.id === v.sort);
  const of = (r: T): string | number | undefined => {
    if (field) return typeof r.custom[field.id] === "boolean" ? 1 : (r.custom[field.id] as string | number | undefined);
    if (v.sort === "company") return r.company || undefined;
    if (v.sort === "updated") return r.updatedAt.getTime();
    if (v.sort === "added") return r.createdAt.getTime();
    if (v.sort === "followUp") return r.followUpOn ?? undefined;
    return r.name;
  };
  return rows
    .map((r) => ({ r, k: of(r) }))
    .sort((a, b) => {
      if (a.k === undefined || b.k === undefined) return a.k === b.k ? inOrder.compare(a.r.name, b.r.name) : a.k === undefined ? 1 : -1;
      const by = typeof a.k === "number" && typeof b.k === "number" ? a.k - b.k : inOrder.compare(String(a.k), String(b.k));
      return (v.desc ? -by : by) || inOrder.compare(a.r.name, b.r.name);
    })
    .map((x) => x.r);
}
