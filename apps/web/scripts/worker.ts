/**
 * Keeps mail moving: checks connected mailboxes and sends what's in the outbox.
 * Puts snoozed mail back in the inbox when it's due.
 * Files mail in people's accounts as they did here, for mailboxes set to do that.
 * Puts people out of calls they may no longer be in, and notices when a call is over.
 * Sends chat messages scheduled for later, and reminds people of messages.
 * Reminds people of tasks, and of contacts and companies to follow up.
 * Keeps events in step with people's connected calendars.
 * Sends receipts and news about form responses, if the platform sends mail.
 * Tells owners' own systems what happens to form responses, through webhooks.
 * Tells people about notifications outside the app: pushes to their browsers, what's due today, and a daily email.
 * Asks GitHub how linked pull requests are going, where an admin has turned that on.
 * Forgets guests whose time is up.
 * Reads new files, so that what they say can be searched for.
 * Deletes for good what has been in the trash long enough.
 * Deletes form responses past their form's time limit, and uploads nobody sent.
 * Deletes old questions to the assistant. It never calls an AI provider.
 * Also finishes deleting files that storage couldn't delete at the time, and removes
 * files attached to mail that was never sent.
 * Run it beside the web app, as a service: `pnpm --filter web worker`.
 * Several can run at once; no message is sent twice, and no calendar is synced by two.
 */
import { authFromEnv } from "@platform/auth";
import { createBilling, limitsFromEnv } from "@platform/billing";
import { connect } from "@platform/db";
import { cleanupText, createOutbox, createWebhooks, runCleanup, targetRulesFromEnv } from "@platform/docket/server";
import { mailFromEnv } from "@platform/mail";
import { storageFromEnv } from "@platform/storage";
import { callServerFromEnv, createMailTransport, createSecretBox, createTeam, oauthFromEnv, pushFromEnv } from "@platform/team/server";

const need = (name: string): string => {
  const value = process.env[name];
  if (value) return value;
  console.error(`${name} must be set.`);
  process.exit(1);
};

const h = connect({ url: need("DATABASE_URL"), max: 8 });
// Only used to look up who to notify.
need("SESSION_SECRET");
const auth = authFromEnv(process.env);
const mail = mailFromEnv(process.env);
const webhooks = createWebhooks({ db: h.db, auth, secrets: createSecretBox(need("MAIL_SECRET")), rules: targetRulesFromEnv(process.env) });
const storage = storageFromEnv(process.env);
const billing = createBilling({ db: h.db, limits: limitsFromEnv(process.env) });
const docketMail = mail && createOutbox({ db: h.db, auth, mail, storage, baseUrl: need("APP_URL"), secret: need("MAIL_SECRET") });
const team = createTeam({
  db: h.db,
  auth,
  billing,
  mail: {
    storage,
    secrets: createSecretBox(need("MAIL_SECRET")),
    transport: createMailTransport(),
    oauth: oauthFromEnv(process.env),
  },
  calendars: oauthFromEnv(process.env, "calendar"),
  calls: callServerFromEnv(process.env),
  notices: { push: pushFromEnv(process.env), mail, baseUrl: process.env.APP_URL, secret: need("MAIL_SECRET") },
});

let stopping = false;
const wakes = new Set<() => void>();
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopping = true;
    for (const wake of wakes) wake();
  });
const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const done = () => (clearTimeout(t), wakes.delete(done), resolve());
    const t = setTimeout(done, ms);
    wakes.add(done);
  });
/** Runs something every few seconds until the worker stops. Each on its own, so a slow mailbox doesn't hold up calendars. */
async function keep(what: string, run: () => Promise<unknown>, every = 5_000): Promise<void> {
  while (!stopping) {
    try {
      await run();
    } catch (e) {
      console.error(`${what}:`, e);
    }
    if (!stopping) await wait(every);
  }
}

console.log("Mail worker started.");
let nextCheck = 0;
await Promise.all([
  keep("Mail worker", async () => {
    await team.mail.deliver();
    if (Date.now() < nextCheck) return;
    nextCheck = Date.now() + 60_000;
    await team.mail.receiveAll();
  }),
  keep("Snoozed mail", () => team.mail.wake()),
  // Apart from checking and sending, so a slow account holds up neither.
  keep("Changes to mail accounts", () => team.mail.pushChanges()),
  ...(docketMail ? [keep("Docket mail", () => docketMail.deliver()), keep("Docket summaries", () => docketMail.summarise(), 60_000), keep("Tidying Docket mail", () => docketMail.tidy(), 3_600_000)] : []),
  keep("Webhooks", () => webhooks.deliver()),
  keep("Tidying webhooks", () => webhooks.tidy(), 3_600_000),
  ...(team.notices.offered.push ? [keep("Notifications", () => team.notices.push(), 2_000), keep("What's due today", () => team.notices.pushDue(), 60_000)] : []),
  ...(team.notices.offered.digest ? [keep("Daily emails", () => team.notices.sendDigests(), 60_000)] : []),
  keep("Docket clean-up", async () => {
    const gone = await runCleanup({ db: h.db, storage, billing });
    console.log(gone ? `Clean-up: ${cleanupText(gone)}.` : "Clean-up: another one is running.");
  }, 3_600_000),
  keep("Call worker", () => team.calls.sweep(), 10_000),
  keep("Scheduled messages", () => team.chat.sendDue()),
  keep("Message reminders", () => team.chat.remindDue(), 10_000),
  keep("Task reminders", () => team.tasks.remindDue(), 10_000),
  keep("Follow-ups", () => team.crm.remindDue(), 10_000),
  keep("Reminders", () => team.events.remind(), 20_000),
  keep("Calendar worker", () => team.calendars.syncAll()),
  keep("GitHub worker", () => team.github.refresh()),
  keep("Tidying guests", () => team.guests.tidy(), 3_600_000),
  // Apart from the rest and from each other: a file that can't be deleted mustn't stop mail.
  keep("Emptying the trash", () => team.trash.tidy(), 3_600_000),
  keep("Reading files", () => team.files.index()),
  keep("Tidying files", () => team.files.tidy(), 60_000),
  keep("Counting files", () => team.files.recount(), 3_600_000),
  keep("Tidying the assistant", () => team.assistant.tidy(), 60_000),
  keep("Tidying attachments", () => team.mail.tidy(), 60_000),
]);
await h.close();
