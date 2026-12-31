/** Makes a database (and a bucket, if TEST_S3_ENDPOINT is set), fills it with the development data, and starts the built app on them. */
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "@platform/db";
import { AwsClient } from "aws4fetch";
import { sql } from "drizzle-orm";
import { BASE, PORT } from "./env";

if (!existsSync(".next/BUILD_ID")) throw new Error("Build the app first: pnpm build");
const server = process.env.TEST_DATABASE_URL ?? "postgres://docket:docket@localhost:5432/docket_test";
const name = `docket_e2e_${randomBytes(6).toString("hex")}`;
const onServer = async (what: string) => {
  const h = connect({ url: server, max: 1 });
  await h.db.execute(sql.raw(what)).finally(() => h.close());
};
await onServer(`CREATE DATABASE ${name}`);
const url = new URL(server);
url.pathname = `/${name}`;
const folder = mkdtempSync(join(tmpdir(), "docket-e2e-"));

const secret = () => randomBytes(32).toString("hex");
const env: NodeJS.ProcessEnv = {
  ...process.env,
  DATABASE_URL: url.toString(),
  SESSION_SECRET: secret(),
  STORAGE_SECRET: secret(),
  SPAM_SECRET: secret(),
  MAIL_SECRET: secret(),
  STORAGE_DIR: join(folder, "files"),
  APP_URL: BASE,
  PLATFORM_DEV_AUTH: "allow",
  PLATFORM_PEOPLE_FILE: "",
};
const { TEST_S3_ENDPOINT: endpoint, TEST_S3_ACCESS_KEY_ID: accessKeyId = "", TEST_S3_SECRET_ACCESS_KEY: secretAccessKey = "" } = process.env;
if (endpoint) {
  const bucket = name.replaceAll("_", "-");
  const made = await new AwsClient({ accessKeyId, secretAccessKey, service: "s3", region: "us-east-1" }).fetch(`${endpoint}/${bucket}`, { method: "PUT" });
  if (!made.ok) throw new Error(`Couldn't make a bucket: ${made.status}`);
  Object.assign(env, { S3_BUCKET: bucket, S3_ENDPOINT: endpoint, S3_ACCESS_KEY_ID: accessKeyId, S3_SECRET_ACCESS_KEY: secretAccessKey });
}

let over = false;
async function finish(code: number) {
  if (over) return;
  over = true;
  rmSync(folder, { recursive: true, force: true });
  await onServer(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  process.exit(code);
}
for (const script of ["migrate", "seed-dev"]) {
  const { status } = spawnSync(process.execPath, ["--import", "tsx", `scripts/${script}.ts`], { env, stdio: "inherit" });
  if (status !== 0) await finish(1);
}
const app = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "--port", String(PORT)], { env: { ...env, NODE_ENV: "production" }, stdio: "inherit" });
app.on("exit", (code) => void finish(code ?? 0));
for (const signal of ["SIGTERM", "SIGINT"] as const) process.on(signal, () => app.kill("SIGTERM"));
