/**
 * Development data: publishes the household-benefits example in the seeded
 * workspace at /f/household-benefits, and adds demo data to the team apps.
 * Safe to run again (skips whatever is present).
 */
import { readFile } from "node:fs/promises";
import { DEV_WORKSPACE_ID, devMembers } from "@platform/auth";
import { newId } from "@platform/core";
import { connect } from "@platform/db";
import { tables } from "@platform/docket/server";
import { validateFormDefinition } from "@platform/docket/validate";
import { eq } from "drizzle-orm";
import { seedTeam } from "./seed-team";

const url = process.env.DATABASE_URL;
if (!url) {
  console.error("DATABASE_URL isn't set.");
  process.exit(1);
}
if (process.env.NODE_ENV === "production") {
  console.error("Refusing to seed development data in production.");
  process.exit(1);
}

const raw = JSON.parse(await readFile(new URL("../../../packages/docket/fixtures/household-benefits.form.json", import.meta.url), "utf8"));
const checked = validateFormDefinition(raw);
if (!checked.ok) throw new Error(`The example form isn't valid: ${JSON.stringify(checked.errors)}`);
const definition = checked.definition;

const h = connect({ url, max: 1 });
try {
  const slug = "household-benefits";
  const [existing] = await h.db.select({ id: tables.forms.id }).from(tables.forms).where(eq(tables.forms.slug, slug));
  if (existing) {
    console.log(`Already seeded: /f/${slug}`);
  } else {
    const author = devMembers[0]!.user.id;
    const id = newId("frm");
    await h.db.transaction(async (tx) => {
      await tx.insert(tables.forms).values({ id, workspaceId: DEV_WORKSPACE_ID, slug, draft: definition, createdBy: author });
      await tx.insert(tables.formVersions).values({ formId: id, version: 1, definition, publishedBy: author });
      await tx.update(tables.forms).set({ publishedVersion: 1 }).where(eq(tables.forms.id, id));
    });
    console.log(`Seeded and published: /f/${slug}`);
  }

  const { SESSION_SECRET, STORAGE_SECRET, MAIL_SECRET, STORAGE_DIR } = process.env;
  if (!SESSION_SECRET || !STORAGE_SECRET || !MAIL_SECRET) console.log("Skipped the team apps: SESSION_SECRET, STORAGE_SECRET and MAIL_SECRET must be set.");
  else console.log((await seedTeam(h, { SESSION_SECRET, STORAGE_SECRET, MAIL_SECRET, STORAGE_DIR })) ? "Seeded the team apps." : "Team apps already seeded.");
} finally {
  await h.close();
}
