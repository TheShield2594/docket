/**
 * Routine clean-up. Run it from cron or a systemd timer, e.g. hourly:
 *   pnpm --filter web db:cleanup
 *
 * - Expired "save and finish later" links, and the unfinished answers left with no link.
 * - Uploads never attached to a response, after a day.
 */
import { createMemoryBilling } from "@platform/billing";
import { connect } from "@platform/db";
import { createResponseService, createUploadService } from "@platform/docket/server";
import { createLocalStorage } from "@platform/storage";

const url = process.env.DATABASE_URL;
const storageSecret = process.env.STORAGE_SECRET;
if (!url || !storageSecret) {
  console.error("DATABASE_URL and STORAGE_SECRET must be set.");
  process.exit(1);
}
const h = connect({ url, max: 1 });
try {
  const storage = createLocalStorage({ root: process.env.STORAGE_DIR ?? "./.data/files", secret: storageSecret, urlBase: "/api/files" });
  // Billing isn't used by the clean-up; the service just needs one.
  const abandoned = await createResponseService({ db: h.db, billing: createMemoryBilling() }).removeAbandoned();
  const files = await createUploadService({ db: h.db, storage }).removeUnattached();
  console.log(`Removed ${abandoned.tokens} expired links, ${abandoned.responses} unfinished responses and ${files} unattached uploads.`);
} finally {
  await h.close();
}
