import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { newId } from "@platform/core";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { partFor } from "../src/engine";
import type { FormDefinition, FormDefinitionInput } from "../src/schema";
import { formDefinitionSchema } from "../src/schema";
import { createFormService, createInboxService, createResponseService, findPublishedForm, preparePublished, tables, writeReceipt, type PublishedForm } from "../src/server";
import * as ops from "../src/ui/builder/ops";
import { validateFormDefinition } from "../src/validate";
import { testDb, type TestDb } from "./pg";

const applicant = { id: "applicant", label: "Applicant", sections: ["about"] };
const employer = { id: "employer", label: "Employer", sections: ["job"] };
const reviewer = { id: "reviewer", label: "Reviewer", sections: ["signoff"], seesEarlier: true };
type People = NonNullable<NonNullable<FormDefinitionInput["settings"]>["participants"]>;

const input = (participants: People = [applicant, employer, reviewer], settings: FormDefinitionInput["settings"] = {}): FormDefinitionInput => ({
  schemaVersion: 1,
  title: "Reference",
  pages: [
    {
      id: "p1",
      title: "You",
      sections: [
        {
          id: "about",
          title: "About you",
          fields: [
            { id: "name", type: "text", label: "Name", required: true },
            { id: "salary", type: "number", label: "What you say you earn" },
            { id: "kind", type: "single_choice", label: "Kind", options: [{ value: "ft", label: "Full time" }, { value: "pt", label: "Part time" }] },
            { id: "diary", type: "long_text", label: "Anything private" },
          ],
        },
      ],
    },
    {
      id: "p2",
      title: "Job",
      sections: [
        {
          id: "job",
          title: "{{ name }}'s job",
          fields: [
            { id: "source", type: "hidden", label: "Source" },
            { id: "hours", type: "number", label: "Hours for {{ kind }}", required: true, visibleIf: 'kind == "pt"' },
            { id: "boss", type: "text", label: "Your name", required: true },
            { id: "tel", type: "phone", label: "Phone", defaultCountry: "GB" },
            { id: "proof", type: "file", label: "Proof" },
            { id: "yearly", type: "calculated", label: "Yearly", expr: "hours * 52" },
          ],
        },
        { id: "signoff", fields: [{ id: "ok", type: "checkbox", label: "Checked", required: true }, { id: "mail", type: "email", label: "Your email" }] },
      ],
    },
  ],
  settings: { docket: { statuses: ["new", "checking", "ready"] }, participants, ...settings },
});
const codes = (def: unknown) => {
  const r = validateFormDefinition(def);
  return r.ok ? [] : r.errors.map((e) => e.code);
};
const parse = (d: FormDefinitionInput): FormDefinition => formDefinitionSchema.parse(d);

describe("who fills in what", () => {
  it("takes each section by exactly one person", () => {
    expect(codes(input())).toEqual([]);
    expect(codes(input([]))).toEqual([]);
    expect(codes(input([applicant]))).toEqual(["one_person", "nobody_fills", "nobody_fills"]);
    expect(codes(input([applicant, employer]))).toEqual(["nobody_fills"]);
    expect(codes(input([applicant, employer, { ...reviewer, sections: ["signoff", "job"] }]))).toEqual(["section_taken"]);
    expect(codes(input([applicant, employer, reviewer, { id: "employer", label: "X", sections: ["gone"], moveTo: "nowhere" }]))).toEqual(["duplicate_person_id", "unknown_section", "unknown_status"]);
    expect(codes(input([applicant, employer, reviewer, { id: "x", label: "X" }]))).toEqual(["nothing_to_fill"]);
  });

  it("doesn't let a question turn on what a later person says, but hidden fields are there from the start", () => {
    const with_ = (visibleIf: string) => {
      const d = input();
      Object.assign(d.pages[0]!.sections[0]!.fields[3]!, { visibleIf });
      return d;
    };
    expect(codes(with_('boss == "x"'))).toEqual(["from_later_person"]);
    expect(codes(with_('source == "x"'))).toEqual([]);
    const page = input();
    page.pages[1]!.title = "For {{ mail }}";
    expect(codes(page)).toEqual(["from_later_person"]);
  });

  it("sends someone only their part, and only the earlier answers it uses", () => {
    const def = parse(input());
    const prepared = preparePublished("frm_part", 1, def);
    const part = partFor(prepared, def.settings.participants[1]!, { name: "Ada", salary: 9, kind: "pt", diary: "secret", source: "post" });
    expect(part.answers).toEqual({ name: "Ada", kind: "pt", source: "post" });
    const sent = JSON.stringify(part.definition);
    expect(sent).not.toMatch(/Anything private|What you say you earn|Checked|About you|Reviewer/);
    expect(sent).toContain("Part time");
    expect(part.fills).toEqual(["job"]);
    expect(part.order).not.toContain("diary");
    expect(partFor(prepared, def.settings.participants[0]!, {}).definition.pages).toHaveLength(1);
  });

  it("is kept straight as the form is built", () => {
    let def = ops.setSeveral(parse(input([])), true);
    expect(def.settings.participants.map((p) => p.sections)).toEqual([["about", "job"], ["signoff"]]);
    def = ops.tidyPeople(ops.addSection(def, "p1").def);
    expect(def.settings.participants[0]!.sections).toHaveLength(3);
    def = ops.tidyPeople(ops.removePage(def, "p1"));
    expect(def.settings.participants[0]!.sections).toEqual(["job"]);
    expect(ops.tidyPeople(def)).toBe(def);
    def = ops.addPerson(ops.updatePerson(def, 1, { label: "Boss", moveTo: "ready" }));
    def = ops.giveSection(def, "job", "person_3");
    expect(def.settings.participants.map((p) => p.sections)).toEqual([[], ["signoff"], ["job"]]);
    def = ops.movePerson(def, 2, -1);
    expect(ops.movePerson(def, 0, -1)).toBe(def);
    expect(def.settings.participants.map((p) => p.id)).toEqual(["person_1", "person_3", "person_2"]);
    def = ops.removePerson(def, 1);
    expect(def.settings.participants[0]!.sections).toEqual(["job"]);
    expect(() => ops.removePerson(def, 0)).toThrow(/turn this off/);
    expect(ops.updatePerson(def, 1, { moveTo: undefined }).settings.participants[1]).not.toHaveProperty("moveTo");
    expect(ops.setSeveral(def, false).settings.participants).toEqual([]);
  });
});

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("several people filling in one response", () => {
  afterAll(() => h.drop());
  const auth = createDevAuth({ secret: "s".repeat(32), members: devMembers, env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const [editor, admin] = [as("usr_dev_james"), as("usr_dev_maria")];
  const formsSvc = createFormService({ db: h.db, auth });
  const inbox = createInboxService({ db: h.db, auth });
  let clock = new Date();
  const svc = createResponseService({ db: h.db, billing: createMemoryBilling(), now: () => clock });
  beforeEach(() => void (clock = new Date()));
  const today = "2026-12-12";
  let n = 0;
  async function publish(def = input()) {
    const f = await formsSvc.create(editor, { title: "T", slug: `people-${++n}` });
    await formsSvc.saveDraft(editor, f.id, def, f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, f.id, await formsSvc.previewPublish(editor, f.id));
    return (await findPublishedForm(h.db, f.slug))!;
  }
  async function begin(form: PublishedForm, answers: Record<string, unknown> = { name: "Ada", kind: "pt", diary: "secret" }) {
    const out = await svc.submit(form, { answers, today });
    if (!out.ok) throw new Error(out.reason);
    return { id: out.id, token: out.next!.token, out };
  }
  const row = async (id: string) => (await h.db.select().from(tables.responses).where(eq(tables.responses.id, id)))[0]!;
  const job = { hours: 10, boss: "Grace", tel: "07400 123456" };

  it("goes from one to the next until everyone has sent their part", async () => {
    const form = await publish(input([applicant, { ...employer, moveTo: "checking" }, reviewer], { respondentEdit: { enabled: true } }));
    const { id, token, out } = await begin(form, { name: "Ada", kind: "pt", source: "post" });
    expect(out).toMatchObject({ edit: null, next: { label: "Employer" } });
    expect(await row(id)).toMatchObject({ state: "submitted", status: "new", data: { name: "Ada", kind: "pt", source: "post" }, participants: [{ role: "applicant", fieldScope: ["name", "salary", "kind", "diary"], submittedAt: clock.toISOString() }, { role: "employer", invitedAt: clock.toISOString(), submittedAt: null }, { role: "reviewer", invitedAt: null }] });
    expect(JSON.stringify(await h.db.select().from(tables.participantLinks))).not.toContain(token);

    const open = await svc.openPart(form, token);
    expect(open).toMatchObject({ ok: true, person: { label: "Employer" }, answers: { name: "Ada", kind: "pt" }, earlier: null, started: false });
    expect(await svc.submitPart(form, token, { answers: { boss: "" }, today })).toMatchObject({ reason: "invalid", errors: [{ fieldId: "hours" }, { fieldId: "boss" }] });
    const second = await svc.submitPart(form, token, { answers: job, today });
    expect(second).toMatchObject({ ok: true, next: { label: "Reviewer" } });
    expect(await row(id)).toMatchObject({ status: "checking", data: { name: "Ada", source: "post", ...job, tel_e164: "+447400123456", yearly: 520 } });
    expect(await svc.openPart(form, token)).toMatchObject({ ok: false, reason: "sent" });
    expect(await svc.submitPart(form, token, { answers: job, today })).toMatchObject({ reason: "sent" });

    clock = new Date(clock.getTime() + 60_000);
    const last = second.ok ? second.next!.token : "";
    const read = await svc.openPart(form, last);
    expect(read.ok && read.earlier!.state.sections).toEqual({ about: { visible: true }, job: { visible: true }, signoff: { visible: false } });
    expect(await svc.submitPart(form, last, { answers: { ok: true }, today })).toMatchObject({ ok: true, next: null });
    const d = await inbox.get(editor, id);
    expect(d.people.map((p) => [p.label, p.state, p.next])).toEqual([["Applicant", "submitted", false], ["Employer", "submitted", false], ["Reviewer", "submitted", false]]);
    expect(d.activity.map((a) => a.type)).toEqual(["submitted", "part_submitted", "status_changed", "part_submitted"]);
    expect(d.activity[1]).toMatchObject({ actorId: d.people[1]!.id, detail: { role: "employer" } });
    await expect(inbox.invite(editor, id)).rejects.toThrow(/Everyone/);
    const csv = (await inbox.exportResponses(editor, form.id, "csv")).body;
    expect(csv.split("\r\n")[0]).toContain("redacted_fields,participants,");
    expect(csv).toContain('""role"":""reviewer""');
  });

  it("refuses answers to someone else's questions, and changes nothing", async () => {
    const form = await publish();
    expect(await svc.submit(form, { answers: { name: "Ada", boss: "Me" }, today })).toEqual({ ok: false, reason: "not_yours" });
    const { id, token } = await begin(form);
    const before = (await row(id)).data;
    for (const answers of [{ ...job, name: "Mallory" }, { ...job, ok: true }]) {
      expect(await svc.submitPart(form, token, { answers, today })).toEqual({ ok: false, reason: "not_yours" });
      expect(await svc.savePart(form, token, { answers, today })).toEqual({ ok: false, reason: "not_yours" });
    }
    // Nor can they set what only a link does.
    await svc.submitPart(form, token, { answers: { ...job, source: "forged", yearly: 1 }, today });
    const { data } = await row(id);
    expect(data).toMatchObject({ ...before, yearly: 520 });
    expect(data).not.toHaveProperty("source");
  });

  it("keeps what someone saves to themselves until they send it", async () => {
    const form = await publish();
    const { id, token } = await begin(form);
    const fileId = newId("fil");
    await h.db.insert(tables.files).values({ id: fileId, workspaceId: form.workspaceId, formId: form.id, fieldId: "proof", storageKey: fileId, name: "a.pdf", size: 1, mimeType: "application/pdf", sha256: "0" });
    const proof = [{ fileId, name: "a.pdf", size: 1, mimeType: "application/pdf" }];
    expect(await svc.savePart(form, token, { answers: { boss: "Gr", proof }, lastPageId: "p2", lastFieldId: "boss", today })).toMatchObject({ ok: true });
    expect((await row(id)).data).not.toHaveProperty("boss");
    const d = await inbox.get(editor, id);
    expect(d.files).toEqual([]);
    expect(d.people[1]).toMatchObject({ state: "started", next: true });
    expect(await svc.openPart(form, token)).toMatchObject({ started: true, answers: { boss: "Gr", proof }, lastPageId: "p2", lastFieldId: "boss" });

    // A new link stops the old one, and carries on from what was saved.
    const { link } = await inbox.invite(editor, id, "grace@example.com");
    expect(await svc.openPart(form, token)).toMatchObject({ reason: "gone" });
    expect(await svc.openPart(form, link.token)).toMatchObject({ ok: true, answers: { boss: "Gr" } });
    await svc.notePartEmail(form, link.token, "g@example.com");
    expect((await inbox.get(editor, id)).people[1]).toMatchObject({ email: "g@example.com" });
    await svc.submitPart(form, link.token, { answers: { ...job, proof }, today });
    expect((await inbox.get(editor, id)).files).toHaveLength(1);
  });

  it("stops when it's closed, decided, redacted, too late or for another form", async () => {
    const form = await publish();
    const reason = async (token: string, at = form) => {
      const r = await svc.openPart(at, token);
      return r.ok ? null : r.reason;
    };
    const { id, token } = await begin(form);
    expect(await reason("x")).toBe("gone");
    expect(await reason(token, await publish())).toBe("gone");
    expect(await reason(token, { ...form, closed: true } as PublishedForm)).toBe("form_closed");
    await inbox.close(editor, id);
    expect(await reason(token)).toBe("closed");
    await expect(inbox.invite(editor, id)).rejects.toThrow(/Reopen/);
    await inbox.reopen(editor, id);
    await inbox.decide(editor, id, "approved", null);
    expect(await reason(token)).toBe("decided");
    await expect(inbox.invite(editor, id)).rejects.toThrow(/decision/);
    await inbox.undoDecision(editor, id);
    await expect(inbox.invite(as("usr_dev_lena"), id)).rejects.toThrow();
    clock = new Date(clock.getTime() + 31 * 86_400_000);
    expect(await reason(token)).toBe("gone");
    clock = new Date();
    await svc.savePart(form, token, { answers: { boss: "Gr" }, today });
    await svc.notePartEmail(form, token, "g@example.com");
    await inbox.redact(admin, id, { fields: "all" });
    expect(await reason(token)).toBe("gone");
    expect(await h.db.select().from(tables.participantLinks).where(eq(tables.participantLinks.responseId, id))).toEqual([]);
    expect(JSON.stringify((await row(id)).participants)).not.toContain("g@example.com");
    await expect(inbox.invite(editor, id)).rejects.toThrow(/redacted/);
  });

  it("goes by the version the first person filled in, and can be saved for later by them too", async () => {
    const form = await publish(input(undefined, { saveAndResume: { expiresDays: 5 } }));
    const kept = await svc.saveProgress(form, { answers: { name: "Ada", boss: "not mine" }, today });
    expect(kept.ok && (await svc.resume(form, kept.token))!.answers).toEqual({ name: "Ada" });
    const out = await svc.submit(form, { answers: { name: "Ada" }, resumeToken: kept.ok ? kept.token : null, today });
    expect(out.ok && (await row(out.id)).participants.map((p) => p.role)).toEqual(["applicant", "employer", "reviewer"]);
    const f = await formsSvc.get(editor, form.id);
    await formsSvc.saveDraft(editor, form.id, input([]), f.draftUpdatedAt.toISOString());
    await formsSvc.publish(editor, form.id, await formsSvc.previewPublish(editor, form.id));
    const latest = (await findPublishedForm(h.db, f.slug))!;
    expect(await svc.openPart(latest, out.ok ? out.next!.token : "")).toMatchObject({ ok: true, person: { id: "employer" }, form: { version: 1 } });
  });

  it("puts only their own part in someone's emailed copy", async () => {
    const def = parse(input(undefined, { receipt: { email: { fieldId: "mail" } } }));
    const mail = writeReceipt({ id: "frm_receipt", version: 1, definition: def }, { id: "rsp_x", data: { name: "Ada", diary: "secret", ok: true, mail: "r@example.com" }, submittedAt: clock })!;
    expect(mail.text).toContain("Checked");
    expect(mail.text).not.toContain("secret");
  });
});
