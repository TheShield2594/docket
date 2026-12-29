"use server";

import { crmViewQuery, isCrmKind, splitTags, type CrmKind, type CrmView } from "@platform/team/crm";
import type { CrmChange, CrmSeveral } from "@platform/team/server";
import { redirect } from "next/navigation";
import { attempt, maybe, text } from "@/lib/actions";
import { team } from "@/lib/platform";
import { timeZone } from "@/lib/time";

const home = (kind: CrmKind) => (kind === "contact" ? "/contacts" : "/contacts/companies");
const service = (kind: CrmKind) => (kind === "contact" ? team().contacts : team().companies);

export async function saveCrmView(kind: CrmKind, id: string | undefined, view: CrmView, data?: FormData) {
  let to = "";
  const result = await attempt(async (s) => {
    const saved = await team().crm.saveView(s, kind, { id, name: data && text(data, "name"), config: view });
    to = `${home(saved.kind)}?${crmViewQuery(saved.config, saved.id)}`;
  });
  if (result.error) return result;
  redirect(to);
}
export async function removeCrmView(kind: CrmKind, id: string) {
  const result = await attempt((s) => team().crm.removeView(s, id));
  if (result.error) return result;
  redirect(isCrmKind(kind) ? home(kind) : "/contacts");
}

/** Does something to every chosen contact or company. What it couldn't be done to comes back with why. */
export async function changeSeveral(kind: CrmKind, ids: string[], change: CrmChange): Promise<{ error?: string; result?: CrmSeveral }> {
  let result: CrmSeveral | undefined;
  const tz = await timeZone();
  const { error } = await attempt(async (s) => {
    result = await service(kind).several(s, ids, change, tz);
  });
  return error ? { error } : { result: result! };
}

/** With no date in the form, takes the follow-up away. */
export async function setFollowUp(kind: CrmKind, id: string, data?: FormData) {
  const tz = await timeZone();
  return attempt((s) => service(kind).followUp(s, id, (data && text(data, "on")) || null, tz));
}

const options = (data: FormData) => (data.has("options") ? splitTags(text(data, "options")) : undefined);
export async function addCrmField(kind: CrmKind, data: FormData) {
  return attempt((s) => team().crm.addField(s, kind, { name: text(data, "name"), type: text(data, "type"), options: options(data) }));
}
export async function updateCrmField(id: string, data: FormData) {
  return attempt((s) => team().crm.updateField(s, id, { name: maybe(data, "name"), options: options(data) }));
}
export async function removeCrmField(id: string) {
  return attempt((s) => team().crm.removeField(s, id));
}
