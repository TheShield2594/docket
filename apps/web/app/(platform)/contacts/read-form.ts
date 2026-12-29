import "server-only";
import { splitTags } from "@platform/team/crm";
import { maybe, text } from "@/lib/actions";

/** What a form says about tags and the team's own fields. Ones it doesn't have stay as they are. */
export const ownFrom = (data: FormData) => ({
  tags: data.has("tags") ? splitTags(text(data, "tags")) : undefined,
  // A checkbox comes twice when it's ticked: the last one counts.
  custom: Object.fromEntries([...data].flatMap(([k, v]) => (k.startsWith("own.") && typeof v === "string" ? [[k.slice(4), v]] : []))),
});
export const all = (data: FormData, key: string): string[] | undefined => (data.has(key) ? data.getAll(key).map(String) : undefined);
export { maybe, text };
