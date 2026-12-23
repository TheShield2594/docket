/**
 * Keeps mail moving: checks connected mailboxes and sends what's in the outbox.
 * Also finishes deleting files that storage couldn't delete at the time, and removes
 * files attached to mail that was never sent.
 * Run it beside the web app, as a service: `pnpm --filter web worker`.
 * Several can run at once; no message is sent twice.
 */
import { createDevAuth, devMembers } from "@platform/auth";
import { createMemoryBilling } from "@platform/billing";
import { connect } from "@platform/db";
import { createLocalStorage } from "@platform/storage";
import { createMailTransport, createSecretBox, createTeam, oauthFromEnv } from "@platform/team/server";

const need = (name: string): string => {
  const value = process.env[name];
  if (value) return value;
  console.error(`${name} must be set.`);
  process.exit(1);
};

const h = connect({ url: need("DATABASE_URL"), max: 3 });
const team = createTeam({
  db: h.db,
  // Only used to look up who to notify.
  auth: createDevAuth({ secret: need("SESSION_SECRET"), members: devMembers, allowInProduction: process.env.PLATFORM_DEV_AUTH === "allow" }),
  billing: createMemoryBilling(),
  mail: {
    storage: createLocalStorage({ root: process.env.STORAGE_DIR ?? "./.data/files", secret: need("STORAGE_SECRET"), urlBase: "/api/files" }),
    secrets: createSecretBox(need("MAIL_SECRET")),
    transport: createMailTransport(),
    oauth: oauthFromEnv(process.env),
  },
});

let stopping = false;
let wake = () => {};
for (const signal of ["SIGINT", "SIGTERM"] as const)
  process.on(signal, () => {
    stopping = true;
    wake();
  });
const wait = (ms: number) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    wake = () => (clearTimeout(t), resolve());
  });

console.log("Mail worker started.");
let nextCheck = 0;
while (!stopping) {
  try {
    await team.mail.deliver();
    if (Date.now() >= nextCheck) {
      nextCheck = Date.now() + 60_000;
      await team.files.tidy();
      await team.mail.tidy();
      await team.mail.receiveAll();
    }
  } catch (e) {
    console.error("Mail worker:", e);
  }
  if (!stopping) await wait(5_000);
}
await h.close();
