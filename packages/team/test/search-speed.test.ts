/**
 * Measures search in a large workspace. Skipped unless SEARCH_SPEED=1, because
 * making the workspace takes a while:
 *
 *   SEARCH_SPEED=1 pnpm --filter @platform/team exec vitest run test/search-speed.test.ts
 *
 * Results are written to the path in SEARCH_SPEED_OUT, or shown at the end.
 * SEARCH_SPEED=measure doesn't hold them to the target.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { setup, type Setup } from "./helpers";

/** The target: what a person waits at worst for one search, at this size. */
const TARGET_MS = 200;
/** One or two letters can't use an index, so these read everything. */
const SHORT_TARGET_MS = 1000;
const SIZE = { mails: 100_000, messages: 100_000, tasks: 20_000, notes: 5_000, contacts: 20_000, events: 20_000 };
/** A tenth of it all belongs to another workspace, and a fifth of the mail to someone else. */
const WORKSPACE = "CASE WHEN i % 10 = 0 THEN 'wsp_other' ELSE 'wsp_dev' END";

const SEARCHES: [string, string][] = [
  ["one mail has it", "zanzibar"],
  ["nothing has it", "qqxjvkq"],
  ["part of a word", "voic"],
  ["in one mail in fifty", "flamingo"],
  ["in a third of mails", "invoice"],
  ["in nearly every mail", "the"],
  ["two words together", "monthly invoice"],
  ["two letters", "zq"],
  ["two common letters", "in"],
];

describe.skipIf(!process.env.SEARCH_SPEED)("search in a large workspace", { timeout: 400_000 }, () => {
  const report: string[] = [];
  let h: Setup;
  beforeAll(async () => {
    // Null without a PostgreSQL server.
    h = (await setup()) as Setup;
    if (!h) return;
    const run = (q: string) => h.pool.query(q);
    // Building the search indexes at the end is much quicker than keeping them up to date meanwhile.
    const { rows: indexes } = await h.pool.query("SELECT indexname, indexdef FROM pg_indexes WHERE indexdef LIKE '%USING gin%'");
    for (const x of indexes) await run(`DROP INDEX ${x.indexname}`);
    // Words as unevenly spread as real ones: a few everywhere, most of them rare.
    const words = Array.from({ length: 20_000 }, (_, i) => ["the", "and", "in"][i] ?? createHash("md5").update(String(i)).digest("hex").replace(/\d/g, (d) => "aeiouystrn"[Number(d)]!).slice(0, 3 + (i % 8)));
    // The same every time, so two runs can be compared.
    let seed = 1;
    const random = () => (seed = (seed * 48_271) % 2_147_483_647) / 2_147_483_647;
    const prose = (n: number) => Array.from({ length: n }, (_, i) => words[Math.floor(20_000 ** random()) - 1]! + (i % 12 === 11 ? "." : "")).join(" ");
    await run("CREATE TABLE texts (i int, long text, short text, title text)");
    const each = Array.from({ length: 10_000 }, (_, i) => i);
    // Texts are made once and shared out, which is much quicker than writing each.
    await h.pool.query("INSERT INTO texts SELECT * FROM unnest($1::int[], $2::text[], $3::text[], $4::text[])", [each, each.map(() => prose(130)), each.map(() => prose(18)), each.map(() => prose(6))]);
    await run(`CREATE INDEX ON texts (i)`);
    const when = "now() - (i || ' minutes')::interval";
    await run(`INSERT INTO team_mailboxes (id, workspace_id, name, address, owner_id, transport, created_by) VALUES
      ('m_shared', 'wsp_dev', 'Desk', 'desk@x.org', NULL, 'local', 'usr_dev_maria'), ('m_mine', 'wsp_dev', 'M', 'm@x.org', 'usr_dev_maria', 'local', 'usr_dev_maria'),
      ('m_james', 'wsp_dev', 'J', 'j@x.org', 'usr_dev_james', 'local', 'usr_dev_james'), ('m_other', 'wsp_other', 'O', 'o@x.org', NULL, 'local', 'usr_other')`);
    await run(`CREATE TABLE mail AS SELECT i, CASE WHEN i % 10 = 0 THEN 'm_other' WHEN i % 5 = 1 THEN 'm_james' WHEN i % 5 = 2 THEN 'm_mine' ELSE 'm_shared' END AS box FROM generate_series(0, ${SIZE.mails - 1}) i`);
    // Two messages to a conversation.
    await run(`INSERT INTO team_mail_threads (id, workspace_id, mailbox_id, subject, last_at) SELECT 't' || m.i, ${WORKSPACE.replaceAll("i %", "m.i %")}, box, title, ${when.replace("(i", "(m.i")} FROM mail m JOIN texts t ON t.i = m.i % 10000 WHERE (m.i / 10) % 2 = 0`);
    await run(`INSERT INTO team_mail_messages (id, thread_id, mailbox_id, message_id, sender, text, sent_at, state)
      SELECT 'mm' || m.i, 't' || (m.i - CASE WHEN (m.i / 10) % 2 = 0 THEN 0 ELSE 10 END), box, '<' || m.i || '@x.org>', jsonb_build_object('name', 'Person ' || m.i % 500, 'address', 'p' || m.i % 500 || '@x.org'),
        t.long || CASE WHEN m.i = 77777 THEN ' zanzibar' WHEN m.i % 3 = 0 THEN ' your monthly invoice' ELSE '' END || CASE WHEN m.i % 50 = 7 THEN ' flamingo' ELSE '' END || m.i, now() - (m.i || ' minutes')::interval, 'received'
      FROM mail m JOIN texts t ON t.i = (m.i * 7) % 10000`);
    await run(`INSERT INTO team_channels (id, workspace_id, type, name, created_by) VALUES ('c_pub', 'wsp_dev', 'public', 'general', 'u'), ('c_priv', 'wsp_dev', 'private', 'secret', 'u'), ('c_other', 'wsp_other', 'public', 'general', 'u')`);
    await run(`INSERT INTO team_messages (id, workspace_id, channel_id, author_id, body, created_at) SELECT 'ms' || g.i, ${WORKSPACE.replaceAll("i %", "g.i %")}, CASE WHEN g.i % 10 = 0 THEN 'c_other' WHEN g.i % 5 = 1 THEN 'c_priv' ELSE 'c_pub' END, 'usr_dev_james', short, now() - (g.i || ' minutes')::interval FROM generate_series(1, ${SIZE.messages}) g(i) JOIN texts t ON t.i = g.i % 10000`);
    await run(`INSERT INTO team_tasks (id, workspace_id, number, title, body, created_by, updated_at) SELECT 'tk' || g.i, ${WORKSPACE.replaceAll("i %", "g.i %")}, g.i, title, short, 'u', now() - (g.i || ' minutes')::interval FROM generate_series(1, ${SIZE.tasks}) g(i) JOIN texts t ON t.i = g.i % 10000`);
    await run(`INSERT INTO team_notes (id, workspace_id, title, text, is_private, created_by, updated_by, updated_at) SELECT 'n' || i, ${WORKSPACE}, title, long || long || long || long, i % 4 = 0, 'usr_dev_james', 'u', ${when} FROM texts WHERE i < ${SIZE.notes}`);
    await run(`INSERT INTO team_contacts (id, workspace_id, name, email, company, created_by, updated_at) SELECT 'ct' || g.i, ${WORKSPACE.replaceAll("i %", "g.i %")}, left(title, 30), 'c' || g.i || '@x.org', left(short, 30), 'u', now() - (g.i || ' minutes')::interval FROM generate_series(1, ${SIZE.contacts}) g(i) JOIN texts t ON t.i = g.i % 10000`);
    await run(`INSERT INTO team_events (id, workspace_id, title, starts_at, ends_at, uid, created_by) SELECT 'ev' || g.i, ${WORKSPACE.replaceAll("i %", "g.i %")}, title, now() - (g.i || ' minutes')::interval, now(), 'ev' || g.i, 'u' FROM generate_series(1, ${SIZE.events}) g(i) JOIN texts t ON t.i = g.i % 10000`);
    await Promise.all(indexes.map((x) => run(x.indexdef)));
    await run("VACUUM ANALYZE");
  }, 400_000);
  beforeEach((test) => test.skip(!h));
  afterAll(async () => {
    if (!h) return;
    const text = report.join("\n");
    try {
      if (process.env.SEARCH_SPEED_OUT) writeFileSync(process.env.SEARCH_SPEED_OUT, `${text}\n`);
      else process.stdout.write(`\n${text}\n`);
    } finally {
      await h.drop();
    }
  });

  /** The middle one of five. */
  async function time(run: () => Promise<unknown>): Promise<number> {
    const all: number[] = [];
    for (let i = 0; i < 5; i++) {
      const from = performance.now();
      await run();
      all.push(performance.now() - from);
      if (all[0]! > 5000) break;
    }
    return Math.round(all.sort((a, b) => a - b)[Math.floor(all.length / 2)]!);
  }

  it("answers quickly", async () => {
    report.push("| Searching for | Everywhere (ms) | In Mail (ms) |", "|---|---|---|");
    const slow: string[] = [];
    for (const [what, q] of SEARCHES) {
      const all = await time(() => h.team.search(h.maria, q));
      const mail = await time(() => h.team.mail.threads(h.maria, { q }));
      report.push(`| ${what} (\`${q}\`) | ${all} | ${mail} |`);
      if (Math.max(all, mail) > (q.length < 3 ? SHORT_TARGET_MS : TARGET_MS)) slow.push(q);
    }
    if (process.env.SEARCH_SPEED !== "measure") expect(slow).toEqual([]);
  });

  it("doesn't make receiving mail or saving a note noticeably slower", async () => {
    const text = (await h.pool.query("select long from texts where i = 1")).rows[0].long as string;
    const box = await h.team.mail.addMailbox(h.maria, { name: "A", address: "a@bench.test", shared: false });
    await h.team.mail.addMailbox(h.maria, { name: "B", address: "b@bench.test", shared: false });
    let from = performance.now();
    for (let i = 0; i < 200; i++) await h.team.mail.compose(h.maria, { mailboxId: box, to: "b@bench.test", subject: `S ${i}`, text: `${i} ${text}` });
    await h.team.mail.deliver();
    report.push("", `Sending and receiving a mail: ${((performance.now() - from) / 200).toFixed(1)} ms`);
    from = performance.now();
    for (let i = 0; i < 200; i++) await h.team.notes.create(h.maria, { title: `N ${i}`, text: `${i} ${text}`.repeat(4) });
    report.push(`Saving a note: ${((performance.now() - from) / 200).toFixed(1)} ms`);
    const { rows } = await h.pool.query("select pg_size_pretty(sum(pg_table_size(c.oid))) t, pg_size_pretty(sum(pg_indexes_size(c.oid))) i from pg_class c where relkind = 'r' and relname like 'team_%'");
    report.push(`Tables: ${rows[0].t}, indexes: ${rows[0].i}`);
  });
});
