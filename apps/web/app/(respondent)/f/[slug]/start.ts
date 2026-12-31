import { partFor, peopleOf, prefillAnswers, prefillParams, SIGNED_PARAM } from "@platform/docket/engine";
import { preparePublished, signedAnswers, type PublishedForm } from "@platform/docket/server";
import type { ResponseData } from "@platform/docket/schema";
import { todayIn, type FormRendererProps } from "@platform/docket/ui/renderer";
import { currentSession, db } from "@/lib/platform";

type Params = Record<string, string | string[] | undefined>;

/**
 * The answers a form opens with: from its link, and with `account`, from whoever is signed in here.
 * They're only put in front of the respondent. Nothing is saved or sent until they do that.
 */
export async function startFrom(form: PublishedForm, params: Params, { account }: { account: boolean }): Promise<Pick<FormRendererProps, "initialAnswers" | "prefill">> {
  const prepared = preparePublished(form.id, form.version, form.definition);
  const asks = [...prepared.index.fields.values()].some(({ field }) => "prefill" in field && field.prefill && "user" in field.prefill && field.prefill.user);
  const signedIn = account && asks ? (await currentSession())?.user : null;
  const given = params[SIGNED_PARAM];
  const token = Array.isArray(given) ? given[0] : given;
  const signed = await signedAnswers(db(), form.id, token);
  const initialAnswers = prefillAnswers(prepared, { params, signed, user: signedIn }, { today: todayIn(form.definition.settings.timezone) });
  const [first] = peopleOf(form.definition);
  const theirs = first && partFor(prepared, first, initialAnswers as ResponseData).answers;
  if (theirs) for (const id of Object.keys(initialAnswers)) if (!(id in theirs) && prepared.index.fields.get(id)?.field.type !== "hidden") delete initialAnswers[id];
  return { initialAnswers, prefill: { fields: Object.keys(initialAnswers), signed: signed && token ? token : null, params: prefillParams(form.definition) } };
}
