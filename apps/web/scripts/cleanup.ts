/**
 * Routine clean-up, once. The worker does this every hour, so it's only needed where no worker
 * runs, from cron or a systemd timer (docs/clean-up.md), or to do it now:
 *   pnpm --filter web db:cleanup
 *
 * - Expired "save and finish later" links, and the unfinished answers left with no link.
 * - Submitted responses past their form's retention period (Settings → Data).
 * - Uploads never attached to a response, after a day, and those of deleted responses.
 */
import { connect } from "@platform/db";
import { cleanupText, runCleanup } from "@platform/docket/server";
import { createLocalStorage } from "@platform/storage";

const url = process.env.DATABASE_URL;
const storageSecret = process.env.STORAGE_SECRET;
if (!url || !storageSecret) {
  console.error("DATABASE_URL and STORAGE_SECRET must be set.");
  process.exit(1);
}
const h = connect({ url, max: 2 });
try {
  const storage = createLocalStorage({ root: process.env.STORAGE_DIR ?? "./.data/files", secret: storageSecret, urlBase: "/api/files" });
  const gone = await runCleanup({ db: h.db, storage });
  console.log(gone ? `Clean-up: ${cleanupText(gone)}.` : "Another clean-up is running, so there's nothing to do.");
} finally {
  await h.close();
}
