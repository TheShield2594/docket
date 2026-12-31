/** The least role each thing takes, as docs/roles.md says. Everything that takes a session has to be here. */
import { AccessDenied, createDevAuth, devMembers, RANK, type Member, type Role } from "@platform/auth";
import { createLocalStorage } from "@platform/storage";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as server from "../src/server";
import { testDb, type TestDb } from "./pg";

const h = (await testDb()) as TestDb;

describe.skipIf(!h)("roles", () => {
  afterAll(() => h.drop());
  const outsider: Member = { user: { id: "usr_other", name: "Other", email: "o@example.test" }, workspaceId: "wsp_other", role: "admin" };
  const auth = createDevAuth({ secret: "s".repeat(32), members: [...devMembers, outsider], env: "test" });
  const as = (id: string) => auth.sessionFromCookie(auth.signIn(id))!;
  const people: Record<Role, ReturnType<typeof as>> = { viewer: as("usr_dev_lena"), editor: as("usr_dev_james"), admin: as("usr_dev_maria") };
  const db = h?.db;
  const storage = createLocalStorage({ root: "/nowhere", secret: "t".repeat(32), urlBase: "/files" });

  type Needs = Record<string, Role | "none">;
  const services: [string, Record<string, unknown>, Needs][] = [
    ["forms", server.createFormService({ db, auth }), { list: "viewer", get: "viewer", publishedFieldIds: "viewer", expired: "viewer", exportJson: "viewer", create: "editor", importJson: "editor", saveDraft: "editor", previewPublish: "editor", publish: "editor", prefillKey: "editor", replacePrefillKey: "editor", prefillLink: "editor", setClosed: "editor", changeSlug: "editor", remove: "admin" }],
    ["responses", server.createInboxService({ db, auth }), { list: "viewer", get: "viewer", revisions: "viewer", file: "viewer", setStatus: "editor", decide: "editor", invite: "editor", undoDecision: "editor", assign: "editor", close: "editor", reopen: "editor", assignMany: "editor", moveMany: "editor", closeMany: "editor", reopenMany: "editor", addNote: "editor", editNote: "editor", exportResponses: "editor", remove: "admin", redactionPlan: "admin", redact: "admin" }],
    ["blocks", server.createBlocks({ db, auth }), { list: "viewer", get: "viewer", exportAll: "viewer", create: "editor", rename: "editor", saveSection: "editor", remove: "editor", importAll: "editor" }],
    ["insights", server.createStats({ db, auth }), { insights: "viewer", count: "none" }],
    ["logos", server.createLogos({ db, auth, storage }), { forOwner: "viewer", add: "editor", forForm: "none" }],
    ["webhooks", server.createWebhooks({ db, auth, secrets: { seal: (x) => x, open: (x) => x } }), { list: "editor", deliveries: "editor", create: "editor", update: "editor", setEnabled: "editor", replaceSecret: "editor", test: "editor", remove: "editor", redeliver: "editor", deliver: "none", tidy: "none" }],
    [
      "mail",
      server.createOutbox({ db, auth, mail: { send: async () => ({ id: "" }) }, baseUrl: "https://forms.example.org/", secret: "m".repeat(32) }),
      { watchers: "editor", watch: "editor", limitMail: "admin", setLimitMail: "admin", ...Object.fromEntries(["wantsReceipt", "submitted", "overLimit", "sendResumeLink", "sendPartLink", "deliver", "summarise", "tidy", "describeOff", "turnOff"].map((x) => [x, "none" as const])) },
    ],
  ];

  /** What a webhook's own ID leads to is found before its form's workspace is checked, so these need a real one. */
  const ids = async () => {
    const forms = server.createFormService({ db, auth });
    const form = await forms.create(people.editor, { title: "Roles", slug: "roles" });
    const { id } = await server.createWebhooks({ db, auth, secrets: { seal: (x) => x, open: (x) => x } }).create(people.editor, form.id, { url: "https://hooks.invalid/in", events: ["response.submitted"] });
    return { form: form.id, webhook: id };
  };
  let real: Awaited<ReturnType<typeof ids>>;
  beforeAll(async () => void (real = await ids()));
  const BY_WEBHOOK = ["update", "setEnabled", "replaceSecret", "remove", "test"];

  it.each(services)("%s: takes the role it should, and no less", async (what, service, needs) => {
    expect(Object.keys(service).sort()).toEqual(Object.keys(needs).sort());
    for (const [name, role] of Object.entries(needs)) {
      // A delivery's ID leads to its webhook, whose own checks are tried here.
      if (role === "none" || name === "redeliver") continue;
      const id = what === "webhooks" && BY_WEBHOOK.includes(name) ? real.webhook : what === "webhooks" || what === "mail" ? real.form : "nothing";
      /** Whether they're turned away for who they are. That it then finds nothing to do is no matter. */
      const refused = async (who: unknown) => {
        try {
          await (service[name] as (...args: unknown[]) => unknown)(who, id, {}, {});
          return false;
        } catch (e) {
          return e instanceof AccessDenied;
        }
      };
      expect(await refused(null), `${name}, signed out`).toBe(true);
      for (const has of ["viewer", "editor", "admin"] as const) if (RANK[has] < RANK[role]) expect(await refused(people[has]), `${name}, as ${has}`).toBe(true);
      expect(await refused(people[role]), `${name}, as ${role}`).toBe(false);
    }
  });

  it("someone from another workspace finds nothing", async () => {
    const forms = server.createFormService({ db, auth });
    expect(await forms.list(as("usr_other"))).toEqual([]);
    await expect(forms.get(as("usr_other"), real.form)).rejects.toMatchObject({ code: "not_found" });
    await expect(forms.remove(as("usr_other"), real.form)).rejects.toMatchObject({ code: "not_found" });
  });
});
