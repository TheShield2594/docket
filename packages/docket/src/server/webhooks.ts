/**
 * Webhooks: telling an owner's own systems when something happens to a
 * response. What's to be sent is written in the same transaction as the change
 * itself, so a crash loses nothing, and sent by the worker. Each can arrive
 * more than once, and out of order.
 */
import type { Auth, Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import { createHmac, randomBytes } from "node:crypto";
import { and, arrayContains, asc, desc, eq, exists, getTableColumns, inArray, lt, lte, sql } from "drizzle-orm";
import type { Participant, ResponseData, ResponseRecord } from "../schema/response";
import { forms, outbox, webhookDeliveries, webhooks, type ResponseRow, type WebhookAttempt, type WebhookDeliveryRow, type WebhookRow } from "./db/schema";
import { FormError } from "./forms";
import { toResponseRecord } from "./records";
import { checkTarget, post, TargetError, type Resolve, type TargetRules } from "./webhook-target";

export const WEBHOOK_EVENTS = ["response.submitted", "response.part_submitted", "response.edited", "response.status_changed", "response.decided", "response.decision_undone", "response.assigned", "response.closed", "response.reopened", "response.deleted"] as const;
export type WebhookEvent = (typeof WEBHOOK_EVENTS)[number];

export interface WebhookPayload {
  /** The event's ID. The same one if it's sent again, and for every webhook it goes to. */
  id: string;
  type: WebhookEvent | "ping";
  createdAt: string;
  /** A member's user ID, or who else did it. */
  actor: string;
  /** Null for a test. Only the IDs once it's deleted. */
  response: ResponseRecord | Pick<ResponseRecord, "id" | "formId" | "workspaceId"> | null;
}

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type About = Pick<ResponseRow, "id" | "formId" | "workspaceId">;

const MIN = 60_000;
/** Waits after each failed attempt: eight attempts over a day. */
const WAITS = [1, 5, 30, 120, 240, 480, 564].map((m) => m * MIN);
/** How long a send may take before another worker assumes it died. */
const LEASE_MS = 2 * MIN;
const BATCH = 20;
/** How long what was sent, answers and all, is kept so that it can be sent again. */
const KEEP_MS = 30 * 86_400_000;
export const MAX_WEBHOOKS = 10;

/** What an entry in the activity log is called to the outside. Others, such as notes and exports, stay inside. */
const EVENT_OF: Record<string, WebhookEvent> = {
  submitted: "response.submitted",
  part_submitted: "response.part_submitted",
  respondent_edited: "response.edited",
  status_changed: "response.status_changed",
  outcome_recorded: "response.decided",
  outcome_undone: "response.decision_undone",
  assigned: "response.assigned",
  closed: "response.closed",
  reopened: "response.reopened",
};

async function queue(tx: Tx, type: WebhookEvent, about: About, response: WebhookPayload["response"], actor: string, at: Date) {
  const to = await tx
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(and(eq(webhooks.formId, about.formId), eq(webhooks.enabled, true), arrayContains(webhooks.events, [type])));
  if (!to.length) return;
  const body: WebhookPayload = { id: newId("evt"), type, createdAt: at.toISOString(), actor, response };
  await tx.insert(webhookDeliveries).values(to.map((w) => ({ id: newId("dlv"), webhookId: w.id, event: type, responseId: about.id, body, nextAttemptAt: at, createdAt: at })));
}

/** Queues what a change calls for, as part of making it. `row` is the response after it, and `activity` its entry in the log. */
export async function queueChange(tx: Tx, activity: string, row: ResponseRow, actor: string, at: Date): Promise<void> {
  const type = EVENT_OF[activity];
  if (type) await queue(tx, type, row, toResponseRecord(row), actor, at);
}

/** For a response that is going for good: takes its answers out of what was sent or waits to be, and says that it went. */
export async function queueDeleted(tx: Tx, rows: About[], actor: string, at: Date): Promise<void> {
  if (!rows.length) return;
  await tx
    .update(webhookDeliveries)
    .set({ body: null, state: sql`CASE WHEN ${webhookDeliveries.state} IN ('queued', 'sending') THEN 'dropped' ELSE ${webhookDeliveries.state} END` })
    .where(inArray(webhookDeliveries.responseId, rows.map((r) => r.id)));
  for (const { id, formId, workspaceId } of rows) await queue(tx, "response.deleted", { id, formId, workspaceId }, { id, formId, workspaceId }, actor, at);
}

export const withoutEmails = (list: Participant[]): Participant[] => list.map((p) => ({ ...p, email: null }));

/** Takes redacted answers out of what was sent or waits to be. */
export async function redactDeliveries(tx: Tx, responseId: string, without: (data: ResponseData) => ResponseData, redactedFields: string[], /** Who was invited goes too. */ all = false): Promise<void> {
  const rows = await tx.select().from(webhookDeliveries).where(eq(webhookDeliveries.responseId, responseId)).for("update");
  for (const { id, body } of rows) {
    if (!body?.response || !("data" in body.response)) continue;
    const { response } = body;
    await tx
      .update(webhookDeliveries)
      .set({ body: { ...body, response: { ...response, data: without(response.data), ...(all ? { participants: withoutEmails(response.participants) } : {}), meta: { ...response.meta, redactedFields } } } })
      .where(eq(webhookDeliveries.id, id));
  }
}

/** `t=<unix seconds>,v1=<hex HMAC-SHA256 of "t.body">`. */
export const signWebhook = (secret: string, body: string, at: Date): string => {
  const t = Math.floor(at.getTime() / 1000);
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
};

export interface WebhookOptions {
  db: Database;
  auth: Auth;
  /** Keeps the signing secrets unreadable in the database. */
  secrets: { seal(plain: string, context: string): string; open(sealed: string, context: string): string };
  rules?: TargetRules | undefined;
  now?: (() => Date) | undefined;
  /** For tests. */
  resolve?: Resolve | undefined;
  timeoutMs?: number | undefined;
}

export type WebhookInfo = Omit<WebhookRow, "secret">;
export interface WebhookInput {
  url: string;
  events: string[];
}

export function createWebhooks({ db, auth, secrets, rules = {}, now = () => new Date(), resolve, timeoutMs }: WebhookOptions) {
  /** Who may see and change them: whoever may download the answers. */
  async function mustEdit(session: Session | null, formId: string): Promise<Session> {
    auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "editor");
    const [f] = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.id, formId), eq(forms.workspaceId, session!.workspaceId)));
    if (!f) throw new FormError("not_found", "That form doesn't exist, or it's in another workspace.");
    return session!;
  }
  async function find(session: Session | null, id: string): Promise<WebhookRow> {
    const [row] = await db.select().from(webhooks).where(eq(webhooks.id, id));
    const missing = () => new FormError("not_found", "That webhook doesn't exist.");
    if (!row) throw missing();
    await mustEdit(session, row.formId);
    return row;
  }

  function read({ url, events }: WebhookInput) {
    const chosen = WEBHOOK_EVENTS.filter((e) => events.includes(e));
    if (!chosen.length) throw new FormError("invalid", "Choose at least one thing to be told about.");
    try {
      return { url: checkTarget(url, rules).href, events: chosen };
    } catch (e) {
      if (e instanceof TargetError) throw new FormError("invalid", e.message);
      throw e;
    }
  }

  const context = (id: string) => `webhook ${id}`;
  const newSecret = () => `whsec_${randomBytes(32).toString("base64url")}`;
  const { secret: _secret, ...shown } = getTableColumns(webhooks);

  /**
   * Sends one that's due. With `once` (a test, or sending again by hand) it's
   * tried this once, whatever its turn, and failing has no other effect.
   */
  async function deliverOne(id: string, once = false): Promise<WebhookDeliveryRow | null> {
    const at = now();
    // Claimed first, so two workers don't send the same one.
    const [row] = await db
      .update(webhookDeliveries)
      .set({ state: "sending", tries: sql`${webhookDeliveries.tries} + 1`, nextAttemptAt: new Date(at.getTime() + LEASE_MS) })
      .where(and(eq(webhookDeliveries.id, id), once ? undefined : and(inArray(webhookDeliveries.state, ["queued", "sending"]), lte(webhookDeliveries.nextAttemptAt, at))))
      .returning();
    if (!row) return null;
    const [hook] = await db.select().from(webhooks).where(eq(webhooks.id, row.webhookId));
    if (!hook || !row.body) return null;

    const body = JSON.stringify(row.body);
    let sent: Pick<WebhookAttempt, "status" | "ms" | "error">;
    try {
      const signature = signWebhook(secrets.open(hook.secret, context(hook.id)), body, at);
      sent = await post(hook.url, { "docket-signature": signature, "docket-event": row.event, "docket-delivery": row.id }, body, rules, { resolve, ...(timeoutMs ? { timeoutMs } : {}) });
    } catch (e) {
      console.error("Webhook:", e);
      sent = { status: null, ms: 0, error: "It couldn't be signed. Give the webhook a new secret." };
    }

    const wait = WAITS[row.tries - 1];
    const over = once || wait === undefined;
    const attempt: WebhookAttempt = { at: at.toISOString(), ...sent };
    return db.transaction(async (tx) => {
      const [done] = await tx
        .update(webhookDeliveries)
        .set({ state: sent.error === null ? "sent" : over ? "failed" : "queued", nextAttemptAt: new Date(now().getTime() + (wait ?? 0)), attempts: sql`${webhookDeliveries.attempts} || ${JSON.stringify([attempt])}::jsonb` })
        .where(and(eq(webhookDeliveries.id, id), eq(webhookDeliveries.state, "sending"), eq(webhookDeliveries.tries, row.tries)))
        .returning();
      if (sent.error === null) await tx.update(webhooks).set({ lastSentAt: at }).where(eq(webhooks.id, hook.id));
      else if (done && over && !once) await turnOff(tx, hook.id, row.createdAt, sent.error);
      return done ?? null;
    });
  }

  /** Gives up on an address nothing has got through to since `since`. What's waiting for it stays, for if it's turned on again. */
  async function turnOff(tx: Tx, id: string, since: Date, why: string) {
    const [off] = await tx
      .update(webhooks)
      .set({ enabled: false, disabledAt: now(), disabledReason: why })
      .where(and(eq(webhooks.id, id), eq(webhooks.enabled, true), sql`coalesce(${webhooks.lastSentAt}, '-infinity') < ${since.toISOString()}::timestamptz`))
      .returning();
    if (!off) return;
    // Sent by the worker if the platform sends mail. The form's page says so either way.
    const [form] = await tx.select({ workspaceId: forms.workspaceId }).from(forms).where(eq(forms.id, off.formId));
    await tx
      .insert(outbox)
      .values({ id: newId("obx"), workspaceId: form!.workspaceId, kind: "webhook_off", formId: off.formId, userId: off.createdBy, detail: { webhookId: off.id }, dedupeKey: `webhook:${off.id}:${off.disabledAt!.toISOString()}`, nextAttemptAt: now(), createdAt: now() })
      .onConflictDoNothing();
  }

  return {
    async list(session: Session | null, formId: string): Promise<WebhookInfo[]> {
      await mustEdit(session, formId);
      return db.select(shown).from(webhooks).where(eq(webhooks.formId, formId)).orderBy(asc(webhooks.createdAt), asc(webhooks.id));
    },

    /** The last 100 things sent to a form's webhooks, latest first, without what they said. */
    async deliveries(session: Session | null, formId: string) {
      await mustEdit(session, formId);
      const d = webhookDeliveries;
      return db
        .select({ id: d.id, webhookId: d.webhookId, event: d.event, responseId: d.responseId, state: d.state, attempts: d.attempts, nextAttemptAt: d.nextAttemptAt, createdAt: d.createdAt, kept: sql<boolean>`${d.body} IS NOT NULL` })
        .from(d)
        .innerJoin(webhooks, eq(webhooks.id, d.webhookId))
        .where(eq(webhooks.formId, formId))
        .orderBy(desc(d.createdAt), desc(d.id))
        .limit(100);
    },

    /** The secret is given back this once, and never again. */
    async create(session: Session | null, formId: string, input: WebhookInput): Promise<{ id: string; secret: string }> {
      const s = await mustEdit(session, formId);
      const values = read(input);
      const [id, secret] = [newId("whk"), newSecret()];
      await db.transaction(async (tx) => {
        await tx.select({ id: forms.id }).from(forms).where(eq(forms.id, formId)).for("update");
        if ((await tx.select({ id: webhooks.id }).from(webhooks).where(eq(webhooks.formId, formId))).length >= MAX_WEBHOOKS) throw new FormError("invalid", `A form can have ${MAX_WEBHOOKS} webhooks at most.`);
        await tx.insert(webhooks).values({ id, formId, ...values, secret: secrets.seal(secret, context(id)), createdBy: s.user.id, createdAt: now() });
      });
      return { id, secret };
    },

    async update(session: Session | null, id: string, input: WebhookInput): Promise<void> {
      await find(session, id);
      await db.update(webhooks).set(read(input)).where(eq(webhooks.id, id));
    },

    /** What waited while it was off is sent once it's on. What happened meanwhile isn't. */
    async setEnabled(session: Session | null, id: string, enabled: boolean): Promise<void> {
      await find(session, id);
      await db.transaction(async (tx) => {
        await tx.update(webhooks).set({ enabled, disabledAt: null, disabledReason: null }).where(eq(webhooks.id, id));
        if (enabled) await tx.update(webhookDeliveries).set({ tries: 0, nextAttemptAt: now() }).where(and(eq(webhookDeliveries.webhookId, id), eq(webhookDeliveries.state, "queued")));
      });
    },

    /** The old one stops being used straight away. */
    async replaceSecret(session: Session | null, id: string): Promise<string> {
      await find(session, id);
      const secret = newSecret();
      await db.update(webhooks).set({ secret: secrets.seal(secret, context(id)) }).where(eq(webhooks.id, id));
      return secret;
    },

    async remove(session: Session | null, id: string): Promise<void> {
      await find(session, id);
      await db.delete(webhooks).where(eq(webhooks.id, id));
    },

    /** Sends a "ping" now, and says how it went. */
    async test(session: Session | null, id: string): Promise<WebhookAttempt> {
      const s = (await find(session, id), session!);
      const [at, delivery] = [now(), newId("dlv")];
      const body: WebhookPayload = { id: newId("evt"), type: "ping", createdAt: at.toISOString(), actor: s.user.id, response: null };
      // Never due, so that no worker takes it.
      await db.insert(webhookDeliveries).values({ id: delivery, webhookId: id, event: "ping", body, state: "failed", nextAttemptAt: at, createdAt: at });
      return (await deliverOne(delivery, true))!.attempts.at(-1)!;
    },

    /** Sends one again now, the same as it was, and says how it went. */
    async redeliver(session: Session | null, deliveryId: string): Promise<WebhookAttempt> {
      const [row] = await db.select({ webhookId: webhookDeliveries.webhookId }).from(webhookDeliveries).where(eq(webhookDeliveries.id, deliveryId));
      if (!row) throw new FormError("not_found", "That delivery isn't kept any more.");
      await find(session, row.webhookId);
      // Not one that a worker has, or will.
      const [mine] = await db
        .update(webhookDeliveries)
        .set({ state: "failed" })
        .where(and(eq(webhookDeliveries.id, deliveryId), inArray(webhookDeliveries.state, ["sent", "failed"]), sql`${webhookDeliveries.body} IS NOT NULL`))
        .returning({ id: webhookDeliveries.id });
      const done = mine && (await deliverOne(deliveryId, true));
      if (!done) throw new FormError("conflict", "That can't be sent again: it's still on its way, or its response was deleted.");
      return done.attempts.at(-1)!;
    },

    /** Sends what's due, several at once so that a slow server doesn't hold up the rest. Returns how many got there. */
    async deliver(): Promise<number> {
      const d = webhookDeliveries;
      const on = db.select({ id: webhooks.id }).from(webhooks).where(and(eq(webhooks.id, d.webhookId), eq(webhooks.enabled, true)));
      const due = await db.select({ id: d.id }).from(d).where(and(inArray(d.state, ["queued", "sending"]), lte(d.nextAttemptAt, now()), exists(on))).orderBy(asc(d.nextAttemptAt)).limit(BATCH);
      return (await Promise.all(due.map(({ id }) => deliverOne(id)))).filter((r) => r?.state === "sent").length;
    },

    /** Forgets what's a month old, sent or not. */
    async tidy(): Promise<void> {
      await db.delete(webhookDeliveries).where(lt(webhookDeliveries.createdAt, new Date(now().getTime() - KEEP_MS)));
    },
  };
}
export type Webhooks = ReturnType<typeof createWebhooks>;
