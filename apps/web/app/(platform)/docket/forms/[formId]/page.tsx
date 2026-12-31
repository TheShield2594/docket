import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { linkable } from "@platform/docket/engine";
import { isLocked, type Change, type PrefillableField } from "@platform/docket/schema";
import { Flash } from "@/app/(platform)/flash";
import { orNotFound, requireSession } from "@/lib/guard";
import { findPublishedForm } from "@platform/docket/server";
import { embedCode } from "@/lib/embed-code";
import { auth, blocks, db, docketMail, formsService, webhooks } from "@/lib/platform";
import { changeSlug, deleteForm, publishForm, setClosed, setWatchers } from "../../actions";
import { BuilderHost } from "./builder-host";
import { CopyText } from "./copy-text";
import { PrefilledLink, type LinkQuestion } from "./prefilled-link";
import "@platform/docket/ui/renderer.css";
import "@platform/docket/ui/builder.css";

export const dynamic = "force-dynamic";

type Props = { params: Promise<{ formId: string }>; searchParams: Promise<Record<string, string | undefined>> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const session = await requireSession();
  const form = await orNotFound(formsService().get(session, (await params).formId));
  return { title: form.draft.title };
}

const GROUPS: { severity: Change["severity"]; title: string }[] = [
  { severity: "blocked", title: "Can't publish" },
  { severity: "warning", title: "Check before publishing" },
  { severity: "info", title: "Also changing" },
];

/** A question as the link maker asks it. */
function linkQuestion(f: PrefillableField): LinkQuestion {
  const hint = { date: "As 2026-12-31", time: "As 14:30, on a 24-hour clock", multi_choice: "options" in f ? `Any of ${f.options.map((o) => o.value).join(", ")}, with commas between` : undefined }[f.type as string];
  const options = f.type === "checkbox" ? [{ value: "true", label: "Ticked" }, { value: "false", label: "Not ticked" }] : f.type === "single_choice" || f.type === "dropdown" ? f.options : undefined;
  return { id: f.id, label: f.label, hint, locked: isLocked(f), options };
}

export default async function FormPage({ params, searchParams }: Props) {
  const session = await requireSession();
  const { formId } = await params;
  const { notice, error } = await searchParams;
  const svc = formsService();
  const form = await orNotFound(svc.get(session, formId));
  const role = auth().requireWorkspaceRole(session, session.workspaceId, "viewer").role;
  const canEdit = role !== "viewer";
  const preview = canEdit ? await svc.previewPublish(session, formId) : null;
  const publishedIds = canEdit ? await svc.publishedFieldIds(session, formId) : [];
  const saved = canEdit ? (await blocks().list(session)).map(({ id, name, description, section }) => ({ id, name, description, section })) : [];
  const watchers = canEdit ? await docketMail()?.watchers(session, formId) : undefined;
  const hooks = canEdit ? await webhooks().list(session, formId) : undefined;
  const live = canEdit && form.publishedVersion ? (await findPublishedForm(db(), form.slug))?.definition : undefined;
  const embeddable = !!live?.settings.embed?.enabled;
  const questions = live ? linkable(live).map(linkQuestion) : [];
  const asked = await headers();
  // As people type it, if whoever runs the server said. Only ever shown to the person asking.
  const base = process.env.APP_URL ?? `${asked.get("x-forwarded-proto") ?? "http"}://${asked.get("host")}`;
  const expired = await svc.expired(session, formId);
  const versions = Array.from({ length: form.publishedVersion ?? 0 }, (_, i) => i + 1).reverse();

  return (
    <div className="wide">
      <p className="note">
        <Link href="/docket">Forms</Link> /
      </p>
      <h1>{form.draft.title}</h1>
      <div className="meta">
        <span>{form.closed ? "Closed" : form.publishedVersion ? `Live · version ${form.publishedVersion}` : "Draft, not published yet"}</span>
        {form.publishedVersion ? (
          <a href={`/f/${form.slug}`} target="_blank" rel="noreferrer">
            /f/{form.slug}
          </a>
        ) : (
          <span className="tag">/f/{form.slug}</span>
        )}
        {form.publishedVersion ? <Link href={`/docket/forms/${formId}/insights`}>Insights</Link> : null}
      </div>
      <Flash notice={notice} error={error} />

      <div className="cols">
        <div>
          {preview && (
            <section className="panel" aria-labelledby="publish-h">
              <h2 id="publish-h">Publish</h2>
              {preview.errors.length > 0 ? (
                <p>
                  Fix {preview.errors.length === 1 ? "the problem" : `the ${preview.errors.length} problems`} in the draft before
                  publishing.
                </p>
              ) : preview.diff.firstPublish ? (
                <p>
                  This will be the first version. After publishing, each field&apos;s ID is the name its answers are stored under, so
                  changing a field&apos;s type later means adding a new field.
                </p>
              ) : preview.diff.changes.length === 0 ? (
                <p>The draft&apos;s questions and data are the same as version {preview.basedOnVersion}. Publishing updates wording and layout only.</p>
              ) : null}
              {GROUPS.map(({ severity, title }) => {
                const items = preview.diff.changes.filter((c) => c.severity === severity);
                return items.length ? (
                  <div key={severity}>
                    <h3>{title}</h3>
                    <ul className="changes">
                      {items.map((c, i) => (
                        <li key={i} className={severity}>
                          {c.message}
                        </li>
                      ))}
                    </ul>
                  </div>
                ) : null;
              })}
              <form action={publishForm.bind(null, formId)}>
                <input type="hidden" name="draftUpdatedAt" value={preview.draftUpdatedAt} />
                <input type="hidden" name="basedOnVersion" value={preview.basedOnVersion ?? ""} />
                <p>
                  <button type="submit" className="primary" disabled={!preview.canPublish}>
                    Publish version {preview.nextVersion}
                  </button>
                </p>
              </form>
            </section>
          )}

        </div>

        <aside>
          {canEdit && (
            <section className="panel" aria-labelledby="link-h">
              <h2 id="link-h">Link</h2>
              <form action={changeSlug.bind(null, formId)} className="inline">
                <label htmlFor="slug">/f/</label>
                <input id="slug" name="slug" defaultValue={form.slug} pattern="[a-z0-9][a-z0-9\-]{1,62}[a-z0-9]" required />
                <button type="submit">Change</button>
              </form>
              {form.publishedVersion ? <p className="note">Changing it stops the old link working straight away.</p> : null}
              <form action={setClosed.bind(null, formId, !form.closed)}>
                <p>
                  <button type="submit">{form.closed ? "Reopen the form" : "Close the form"}</button>
                </p>
              </form>
            </section>
          )}

          {canEdit && (
            <section className="panel" aria-labelledby="embed-h">
              <h2 id="embed-h">Embed</h2>
              {embeddable ? (
                <>
                  <p className="note">Paste this into a page on another site to show the form there. Change the height to suit.</p>
                  <CopyText label="Code to paste" text={embedCode(base, form.slug, form.draft.title)} button="Copy the code" rows={8} />
                  <p className="note">
                    Hidden fields read the frame&apos;s address, not the page&apos;s. Add what they need to it, such as <code>?utm_source=website</code>.
                  </p>
                </>
              ) : (
                <p className="note">
                  {form.draft.settings.embed.enabled ? "Publish the form to let other sites show it." : "Other sites can't show this form. To let them, turn it on under Settings in the draft below, then publish."}
                </p>
              )}
            </section>
          )}

          {canEdit && (
            <section className="panel" aria-labelledby="prefill-h">
              <h2 id="prefill-h">Prefilled link</h2>
              {questions.length ? (
                <>
                  <p className="note">Fill in what you already know, and send the link. Locked questions can&apos;t be changed by whoever opens it.</p>
                  <PrefilledLink formId={formId} base={base} questions={questions} />
                </>
              ) : (
                <p className="note">No question in the published form can be filled in by its link. To let one, set it up under Prefill in the draft below, then publish.</p>
              )}
            </section>
          )}

          {watchers && (
            <section className="panel" aria-labelledby="watch-h">
              <h2 id="watch-h">Emails about new responses</h2>
              <p className="note">They say there is one, and never what it says.</p>
              <form action={setWatchers.bind(null, formId)}>
                {watchers.map((w) => (
                  <p key={w.userId}>
                    <label>
                      {w.name}{" "}
                      <select name={w.userId} defaultValue={w.mode ?? ""}>
                        <option value="">No emails</option>
                        <option value="each">Each response</option>
                        <option value="daily">Once a day</option>
                      </select>
                    </label>
                  </p>
                ))}
                <button type="submit">Save</button>
              </form>
            </section>
          )}

          {hooks && (
            <section className="panel" aria-labelledby="hooks-h">
              <h2 id="hooks-h">Webhooks</h2>
              {hooks.some((h) => h.disabledAt) && <p role="alert">One was turned off because nothing got through.</p>}
              <p className="note">{hooks.length ? `${hooks.filter((h) => h.enabled).length} of ${hooks.length} turned on.` : "Tell another system when something happens to a response."}</p>
              <p>
                <Link href={`/docket/forms/${formId}/webhooks`}>{hooks.length ? "Webhooks and what was sent" : "Add a webhook"}</Link>
              </p>
            </section>
          )}

          <section className="panel" aria-labelledby="export-h">
            <h2 id="export-h">Export</h2>
            {canEdit && form.publishedVersion ? (
              <>
                <h3>Responses</h3>
                <ul>
                  <li>
                    <a href={`/api/docket/forms/${formId}/responses?format=csv`}>All responses (CSV)</a>
                  </li>
                  <li>
                    <a href={`/api/docket/forms/${formId}/responses?format=json`}>All responses (JSON)</a>
                  </li>
                  <li>
                    <Link href={`/docket/responses?form=${formId}`}>Open them in Responses</Link>
                  </li>
                </ul>
                <h3>Form definition</h3>
              </>
            ) : null}
            <ul>
              <li>
                <a href={`/api/docket/forms/${formId}/export`}>Draft (JSON)</a>, or <a href={`/api/docket/forms/${formId}/export?blocks`}>with the workspace&apos;s blocks</a>
              </li>
              {versions.map((v) => (
                <li key={v}>
                  <a href={`/api/docket/forms/${formId}/export?version=${v}`}>Version {v} (JSON)</a>
                </li>
              ))}
            </ul>
          </section>

          {expired.length > 0 && (
            <section className="panel" aria-labelledby="expired-h">
              <h2 id="expired-h">Deleted by age</h2>
              <p className="note">Responses past the time limit in the form&apos;s settings. Only how many is kept.</p>
              <ul>
                {expired.map((e) => (
                  <li key={e.day}>
                    <time dateTime={e.day}>{e.day}</time>: {e.count}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {role === "admin" && (
            <section className="panel" aria-labelledby="delete-h">
              <h2 id="delete-h">Delete</h2>
              <form action={deleteForm.bind(null, formId)}>
                <p className="note">Only a form with no responses can be deleted. Its published versions go with it.</p>
                <p>
                  <label>
                    <input type="checkbox" name="confirm" value="yes" /> Yes, delete this form
                  </label>
                </p>
                <button type="submit" className="danger">
                  Delete form
                </button>
              </form>
            </section>
          )}
        </aside>
      </div>

      {canEdit ? (
        <section aria-labelledby="builder-h" className="builder-wrap">
          <h2 id="builder-h" className="builder-h">
            Draft
          </h2>
          <BuilderHost formId={formId} initial={form.draft} draftUpdatedAt={form.draftUpdatedAt.toISOString()} publishedIds={publishedIds} canEmail={docketMail() !== null} blocks={saved} />
        </section>
      ) : (
        <p className="note">You can see this form&apos;s settings and exports. Editing needs the editor role.</p>
      )}
    </div>
  );
}
