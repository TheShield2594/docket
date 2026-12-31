/**
 * Mail about responses: receipts, resume links, and news for the form's owners.
 *
 * Only made when the platform can send mail. Everything but the resume link goes
 * through `docket_outbox`, sent by the worker and tried again if that fails. A
 * message is written when it's sent, from the response as it's stored, so the
 * outbox holds no answers and no respondent's address.
 *
 * The resume link is sent straight away instead: its token and the address
 * would otherwise have to be stored, and neither is.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Auth, Session } from "@platform/auth";
import { newId } from "@platform/core";
import type { Database } from "@platform/db";
import type { Storage } from "@platform/storage";
import { esc, isAddress, link, MailError, page, writeNotice, type Message, type PlatformMail } from "@platform/mail";
import { and, asc, count, eq, gt, inArray, lt, lte, sql } from "drizzle-orm";
import { evaluateForm, onlySections } from "../engine/evaluate";
import { peopleOf } from "../engine/people";
import type { FormDefinition } from "../schema/form";
import type { ResponseData } from "../schema/response";
import { NO_ROWS, receiptSections, type ReceiptItem } from "../ui/renderer/receipt-text";
import { todayIn } from "../ui/renderer/theme";
import { forms, formVersions, formWatchers, limitMailOff, outbox, responses, webhooks, type OutboxRow } from "./db/schema";
import { FormError, preparePublished } from "./forms";
import { logoFor } from "./logos";
import { letsEdit, newEditLink, responseReference, type PublishedForm } from "./responses";

type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type WatchMode = "each" | "daily";

export interface OutboxOptions {
  db: Database;
  auth: Auth;
  mail: PlatformMail;
  /** For forms' logos, which receipts go without otherwise. */
  storage?: Storage | undefined;
  /** This platform's own address, for links. Never taken from a request, which could name any. */
  baseUrl: string;
  /** Signs the links that turn mail off. At least 32 characters. */
  secret: string;
  /** Whether one more receipt may go to this address now. So a form can't be used to fill someone's inbox. */
  allowReceipt?: ((address: string) => Promise<boolean>) | undefined;
  now?: () => Date;
}

const MINUTE = 60_000;
/** About a day, all together. */
const WAITS = [1, 5, 15, 60, 180, 360, 720].map((m) => m * MINUTE);
/** If a sender hasn't finished by then, it stopped. */
const LEASE_MS = 5 * MINUTE;
const BATCH = 20;
const KEEP_MS = 30 * 24 * 60 * MINUTE;
/** The hour, where the form is, from which yesterday's summary goes out. */
const DIGEST_HOUR = 7;

const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const paragraphs = (s: string) => s.split(/\n{2,}/).map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`).join("");

function itemsText(items: ReceiptItem[], indent = ""): string {
  return items
    .map((i) => {
      if ("text" in i) return `${indent}${i.label}: ${i.text.replace(/\n/g, `\n${indent}  `)}`;
      return `${indent}${i.label}: ${i.rows.length ? `\n${i.rows.map((r) => `${indent}  ${r.name}\n${itemsText(r.items, `${indent}    `)}`).join("\n")}` : NO_ROWS}`;
    })
    .join("\n");
}
const itemsHtml = (items: ReceiptItem[]): string =>
  `<dl>${items.map((i) => `<dt><strong>${esc(i.label)}</strong></dt><dd>${"text" in i ? esc(i.text).replace(/\n/g, "<br>") : i.rows.length ? i.rows.map((r) => `<p>${esc(r.name)}</p>${itemsHtml(r.items)}`).join("") : NO_ROWS}</dd>`).join("")}</dl>`;

/** Shown at the size it has on the form. Some mail programs only go by the attributes. */
function logoHtml(logo: NonNullable<FormDefinition["theme"]["logo"]>): string {
  const scale = logo.width && logo.height ? Math.min(1, 40 / logo.height, 300 / logo.width) : null;
  const size = scale ? `width="${Math.round(logo.width! * scale)}" height="${Math.round(logo.height! * scale)}"` : 'height="40"';
  return `<p><img src="cid:logo" alt="${logo.decorative ? "" : esc(logo.alt)}" ${size}></p>`;
}

/** A respondent's receipt, from the response as it was saved. Null if there's nobody to send it to. */
export function writeReceipt(form: Pick<PublishedForm, "id" | "version" | "definition">, response: { id: string; data: ResponseData; submittedAt: Date }, /** Where they can change it. */ editUrl?: string, logo?: { mimeType: string; bytes: Uint8Array } | null): Omit<Message, "id"> | null {
  const { receipt, timezone } = form.definition.settings;
  const to = receipt.email && response.data[receipt.email.fieldId];
  if (!receipt.email || typeof to !== "string" || !isAddress(to)) return null;
  const prepared = preparePublished(form.id, form.version, form.definition);
  const whole = evaluateForm(prepared, response.data, { today: todayIn(timezone, response.submittedAt) });
  // Of several people, it's for the one who gives the address, with what they said.
  const person = peopleOf(form.definition).find((p) => p.sections.includes(prepared.index.fields.get(receipt.email!.fieldId)!.section.id));
  const state = person ? onlySections(whole, form.definition, person.sections) : whole;
  const title = form.definition.title;
  const reference = responseReference(response.id);
  const sections = receipt.includeAnswers ? receiptSections(prepared, state) : [];
  const intro = state.render(receipt.email.intro ?? "").trim() || `This is a copy of what you sent to “${title}”.`;
  const quote = `Your reference is ${reference}. Quote it if you get in touch about this.`;
  const change = "You can change your answers until someone starts dealing with them. Anyone with the link can, so keep it private.";
  return {
    to,
    subject: oneLine(receipt.email.subject ?? "") || `Your answers: ${oneLine(title)}`,
    text: [intro, quote, ...sections.map((s) => `${s.title ? `${s.title}\n\n` : ""}${itemsText(s.items)}`), ...(editUrl ? [`${change}\n\n${editUrl}`] : [])].join("\n\n"),
    ...(logo ? { pictures: [{ cid: "logo", ...logo }] } : {}),
    html: page(`${logo ? logoHtml(form.definition.theme.logo!) : ""}<h1>${esc(title)}</h1>${paragraphs(intro)}<p>${esc(quote)}</p>${sections.map((s) => `${s.title ? `<h2>${esc(s.title)}</h2>` : ""}${itemsHtml(s.items)}`).join("")}${editUrl ? `<p>${esc(change)}</p><p>${link(editUrl, "Change your answers")}</p>` : ""}`),
  };
}

export function createOutbox({ db, auth, mail, storage, baseUrl, secret, allowReceipt = async () => true, now = () => new Date() }: OutboxOptions) {
  if (secret.length < 32) throw new Error("The mail secret must be at least 32 characters.");
  const base = baseUrl.replace(/\/+$/, "");

  // ---- Turning mail off, from the mail itself

  const sign = (body: string) => createHmac("sha256", secret).update(`docket mail off\n${body}`).digest("base64url");
  /** For a form's news, or with no form, for plan limits. */
  function offUrl(o: { formId?: string; workspaceId?: string; userId: string }): string {
    const body = Buffer.from(JSON.stringify(o)).toString("base64url");
    return `${base}/api/docket/mail-off?t=${body}.${sign(body)}`;
  }
  function readOff(token: string): { formId?: string; workspaceId?: string; userId: string } | null {
    const [body = "", sig = ""] = token.split(".");
    const [a, b] = [Buffer.from(sig), Buffer.from(sign(body))];
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return JSON.parse(Buffer.from(body, "base64url").toString()) as ReturnType<typeof readOff>;
  }

  // ---- Queueing

  type New = Pick<OutboxRow, "workspaceId" | "kind" | "dedupeKey"> & Partial<OutboxRow>;
  const queue = async (tx: Tx | Database, rows: New[]) => {
    if (rows.length) await tx.insert(outbox).values(rows.map((r) => ({ id: newId("obx"), nextAttemptAt: now(), createdAt: now(), ...r }))).onConflictDoNothing();
  };

  // ---- Writing what's queued

  const member = (workspaceId: string, userId: string) => auth.listWorkspaceMembers(workspaceId).find((m) => m.user.id === userId);

  /** The message as it should be now, or null if it has no point any more. */
  async function write(row: OutboxRow): Promise<Omit<Message, "id"> | null> {
    if (row.kind === "receipt") {
      const [r] = await db
        .select({ id: responses.id, data: responses.data, submittedAt: responses.submittedAt, formId: responses.formId, version: responses.formVersion, redacted: responses.redactedFields, definition: formVersions.definition, slug: forms.slug })
        .from(responses)
        .innerJoin(forms, eq(forms.id, responses.formId))
        .innerJoin(formVersions, and(eq(formVersions.formId, responses.formId), eq(formVersions.version, responses.formVersion)))
        .where(eq(responses.id, row.responseId!));
      // Once some answers have been redacted, a copy would be both late and incomplete.
      if (!r?.submittedAt || r.redacted.length) return null;
      // Only a hash of the link is kept, so it's made as the message is written.
      const edit = letsEdit(r.definition) ? await newEditLink(db, r.id, now()) : null;
      return writeReceipt({ id: r.formId, version: r.version, definition: r.definition }, { id: r.id, data: r.data, submittedAt: r.submittedAt }, edit ? `${base}/f/${r.slug}/edit/${edit.token}` : undefined, storage && (await logoFor(db, storage, r.definition)));
    }
    // People leave, and turn mail off, while it waits.
    const who = member(row.workspaceId, row.userId!);
    if (!who) return null;
    const to = who.user.email;
    if (row.kind === "over_limit") {
      const [off] = await db.select().from(limitMailOff).where(and(eq(limitMailOff.workspaceId, row.workspaceId), eq(limitMailOff.userId, row.userId!)));
      if (off || who.role !== "admin") return null;
      if (row.detail.metric === "storage") return owners(to, "Your workspace is over its plan's limit for form uploads", ["Files people send with your forms are still being saved, and nobody filling in a form is told or stopped."], { url: `${base}/docket/responses`, words: "Open the responses" }, offUrl({ workspaceId: row.workspaceId, userId: row.userId! }), "Stop emails about limits");
      return owners(to, "Your workspace is over its plan's limit for responses", ["Responses are still being saved, and nobody filling in a form is told or stopped. New ones are marked as over the limit."], { url: `${base}/docket/responses`, words: "Open the responses" }, offUrl({ workspaceId: row.workspaceId, userId: row.userId! }), "Stop emails about limits");
    }
    if (row.kind === "webhook_off") {
      const [w] = await db.select({ url: webhooks.url, why: webhooks.disabledReason, at: webhooks.disabledAt, title: sql<string>`${forms.draft} ->> 'title'` }).from(webhooks).innerJoin(forms, eq(forms.id, webhooks.formId)).where(eq(webhooks.id, row.detail.webhookId!));
      if (!w?.at) return null;
      const title = oneLine(w.title);
      const open = { url: `${base}/docket/forms/${row.formId}/webhooks`, words: "Open the form's webhooks" };
      const said = [`Nothing sent to ${new URL(w.url).host} about “${title}” got through for a day, so its webhook was turned off. ${w.why ?? ""}`.trim(), "Responses aren't affected. What was waiting to be sent goes once you turn it on again."];
      return { to, subject: `A webhook was turned off: ${title}`, text: [...said, `${open.words}: ${open.url}`].join("\n\n"), html: page(`${said.map((l) => `<p>${esc(l)}</p>`).join("")}<p>${link(open.url, open.words)}</p>`) };
    }
    const [f] = await db.select({ title: sql<string>`coalesce(${formVersions.definition}, ${forms.draft}) ->> 'title'`, mode: formWatchers.mode }).from(forms).innerJoin(formWatchers, and(eq(formWatchers.formId, forms.id), eq(formWatchers.userId, row.userId!))).leftJoin(formVersions, and(eq(formVersions.formId, forms.id), eq(formVersions.version, forms.publishedVersion))).where(eq(forms.id, row.formId!));
    if (!f || f.mode !== (row.kind === "digest" ? "daily" : "each")) return null;
    const title = oneLine(f.title);
    const off = offUrl({ formId: row.formId!, userId: row.userId! });
    const stop = "Stop emails about this form";
    if (row.kind === "digest") {
      const n = row.detail.count ?? 0;
      const many = n === 1 ? "1 new response" : `${n} new responses`;
      return owners(to, `${many}: ${title}`, [`“${title}” has had ${many} since the last summary.`], { url: `${base}/docket/responses?form=${row.formId}`, words: "Open the responses" }, off, stop);
    }
    // Only that there is one: the answers stay in the platform.
    const reference = responseReference(row.responseId!);
    const { person } = row.detail;
    if (person) return owners(to, `${oneLine(person)} has sent their part: ${title}`, [`${oneLine(person)} has filled in their part of response ${reference} to “${title}”.`], { url: `${base}/docket/responses/${row.responseId}`, words: "Open it" }, off, stop);
    return owners(to, `New response: ${title}`, [`“${title}” has a new response, ${reference}.`], { url: `${base}/docket/responses/${row.responseId}`, words: "Open it" }, off, stop);
  }

  const owners = (to: string, subject: string, lines: string[], open: { url: string; words: string }, off: string, stop: string): Omit<Message, "id"> => writeNotice({ to, subject, lines, open, off: { url: off, words: stop } });

  async function deliverOne(id: string): Promise<boolean> {
    const at = now();
    // Claimed first, so two workers don't send the same one.
    const [row] = await db
      .update(outbox)
      .set({ state: "sending", attempts: sql`${outbox.attempts} + 1`, nextAttemptAt: new Date(at.getTime() + LEASE_MS) })
      .where(and(eq(outbox.id, id), inArray(outbox.state, ["queued", "sending"]), lte(outbox.nextAttemptAt, at)))
      .returning();
    if (!row) return false;
    const mine = and(eq(outbox.id, id), eq(outbox.attempts, row.attempts));
    try {
      const message = await write(row);
      if (message) await mail.send({ ...message, id: `${row.id.toLowerCase()}@${new URL(base).hostname}` });
      await db.update(outbox).set({ state: message ? "sent" : "dropped", error: null }).where(mine);
      return message !== null;
    } catch (e) {
      const known = e instanceof MailError;
      const wait = WAITS[row.attempts - 1];
      const over = (known && e.permanent) || wait === undefined;
      await db
        .update(outbox)
        .set({ state: over ? "failed" : "queued", nextAttemptAt: new Date(now().getTime() + (wait ?? 0)), error: known ? e.message : "Something went wrong here while writing the message." })
        .where(mine);
      // A message that can't be written is ours to fix, so it shouldn't pass unseen.
      if (!known) console.error("Docket mail:", e);
      return false;
    }
  }

  async function mustEditForm(session: Session | null, formId: string): Promise<Session> {
    auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "editor");
    const [f] = await db.select({ id: forms.id }).from(forms).where(and(eq(forms.id, formId), eq(forms.workspaceId, session!.workspaceId)));
    if (!f) throw new FormError("not_found", "That form doesn't exist, or it's in another workspace.");
    return session!;
  }

  return {
    /** Whether the respondent is to be sent a copy. Asked before saving begins, as it may count towards a limit of its own. */
    async wantsReceipt(form: PublishedForm, data: ResponseData): Promise<boolean> {
      const field = form.definition.settings.receipt.email?.fieldId;
      const to = field && data[field];
      return typeof to === "string" && isAddress(to) && (await allowReceipt(to.toLowerCase()));
    },

    /** Queues what a new response calls for, as part of saving it, or with `person`, a later person's part of one. */
    async submitted(tx: Tx, form: PublishedForm, responseId: string, receipt: boolean, person?: { id: string; label: string }): Promise<void> {
      const about = { workspaceId: form.workspaceId, formId: form.id, responseId };
      const watching = await tx.select().from(formWatchers).where(and(eq(formWatchers.formId, form.id), eq(formWatchers.mode, "each")));
      await queue(tx, watching.map((w) => ({ ...about, kind: "new_response" as const, userId: w.userId, ...(person ? { detail: { person: person.label } } : {}), dedupeKey: `new:${responseId}:${w.userId}${person ? `:${person.id}` : ""}` })));
      if (receipt) await queue(tx, [{ ...about, kind: "receipt", dedupeKey: `receipt:${responseId}` }]);
    },

    /** Tells the workspace's admins it's over its limit, once a day at most. */
    async overLimit(workspaceId: string, metric: "responses" | "storage" = "responses"): Promise<void> {
      const day = now().toISOString().slice(0, 10);
      const admins = auth.listWorkspaceMembers(workspaceId).filter((m) => m.role === "admin");
      await queue(db, admins.map((m) => ({ workspaceId, kind: "over_limit" as const, userId: m.user.id, detail: { metric }, dedupeKey: `limit:${workspaceId}:${m.user.id}:${day}${metric === "storage" ? ":storage" : ""}` })));
    },

    /**
     * Emails a resume link that has just been made. The address is used for this
     * and forgotten. `token` must already be known to be good. False if it couldn't be sent.
     */
    async sendResumeLink(form: Pick<PublishedForm, "definition">, slug: string, { token, expiresAt, to }: { token: string; expiresAt: Date; to: string }): Promise<boolean> {
      const title = oneLine(form.definition.title);
      const url = `${base}/f/${slug}/resume/${token}`;
      const until = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: form.definition.settings.timezone ?? "UTC" }).format(expiresAt);
      const first = `Here's the link to finish “${title}”. It works until ${until}.`;
      const last = "Anyone with the link can see and change the answers, so keep it private. If you didn't ask for this, you can ignore it.";
      try {
        await mail.send({ to, subject: `Finish later: ${title}`, text: `${first}\n\n${url}\n\n${last}`, html: page(`<p>${esc(first)}</p><p>${link(url, "Carry on with your answers")}</p><p>${esc(last)}</p>`) });
        return true;
      } catch (e) {
        if (e instanceof MailError) return false;
        throw e;
      }
    },

    /** Emails one of several people the link to their part of a response. False if it couldn't be sent. */
    async sendPartLink(form: Pick<PublishedForm, "definition">, slug: string, { token, expiresAt, label, to }: { token: string; expiresAt: Date; label: string; to: string }): Promise<boolean> {
      const title = oneLine(form.definition.title);
      const url = `${base}/f/${slug}/part/${token}`;
      const until = new Intl.DateTimeFormat("en", { dateStyle: "long", timeZone: form.definition.settings.timezone ?? "UTC" }).format(expiresAt);
      const first = `You've been asked to fill in a part of “${title}”: ${oneLine(label)}. The link works until ${until}.`;
      const last = "It's only for you: anyone with the link can fill in your part, so keep it private. If you weren't expecting this, you can ignore it.";
      try {
        await mail.send({ to, subject: `Your part of a form: ${title}`, text: `${first}\n\n${url}\n\n${last}`, html: page(`<p>${esc(first)}</p><p>${link(url, "Fill in your part")}</p><p>${esc(last)}</p>`) });
        return true;
      } catch (e) {
        if (e instanceof MailError) return false;
        throw e;
      }
    },

    /** Sends what's due. Returns how many went. */
    async deliver(): Promise<number> {
      const due = await db.select({ id: outbox.id }).from(outbox).where(and(inArray(outbox.state, ["queued", "sending"]), lte(outbox.nextAttemptAt, now()))).orderBy(asc(outbox.nextAttemptAt)).limit(BATCH);
      let sent = 0;
      for (const { id } of due) if (await deliverOne(id)) sent++;
      return sent;
    },

    /** Queues the daily summaries that are due: each morning, where the form is, if there's anything to say. */
    async summarise(): Promise<void> {
      const at = now();
      const rows = await db.select({ w: formWatchers, workspaceId: forms.workspaceId, draft: forms.draft }).from(formWatchers).innerJoin(forms, eq(forms.id, formWatchers.formId)).where(eq(formWatchers.mode, "daily"));
      for (const { w, workspaceId, draft } of rows) {
        const tz = (draft as FormDefinition).settings.timezone;
        const today = todayIn(tz, at);
        const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: tz ?? "UTC", hour: "2-digit", hourCycle: "h23" }).format(at));
        if (hour < DIGEST_HOUR || todayIn(tz, w.summarisedAt) >= today) continue;
        await db.transaction(async (tx) => {
          const [mine] = await tx.select().from(formWatchers).where(and(eq(formWatchers.formId, w.formId), eq(formWatchers.userId, w.userId), eq(formWatchers.mode, "daily"))).for("update");
          if (!mine || mine.summarisedAt.getTime() !== w.summarisedAt.getTime()) return;
          await tx.update(formWatchers).set({ summarisedAt: at }).where(and(eq(formWatchers.formId, w.formId), eq(formWatchers.userId, w.userId)));
          const [{ n } = { n: 0 }] = await tx.select({ n: count() }).from(responses).where(and(eq(responses.formId, w.formId), eq(responses.state, "submitted"), gt(responses.submittedAt, w.summarisedAt), lte(responses.submittedAt, at)));
          if (n) await queue(tx, [{ workspaceId, kind: "digest", formId: w.formId, userId: w.userId, detail: { count: n, since: w.summarisedAt.toISOString() }, dedupeKey: `digest:${w.formId}:${w.userId}:${today}` }]);
        });
      }
    },

    /** Forgets what was finished with a month ago. */
    async tidy(): Promise<void> {
      await db.delete(outbox).where(and(inArray(outbox.state, ["sent", "failed", "dropped"]), lt(outbox.createdAt, new Date(now().getTime() - KEEP_MS))));
    },

    /** Everyone in the workspace, and how they hear about this form's responses. */
    async watchers(session: Session | null, formId: string): Promise<{ userId: string; name: string; mode: WatchMode | null }[]> {
      const s = await mustEditForm(session, formId);
      const rows = await db.select().from(formWatchers).where(eq(formWatchers.formId, formId));
      return auth.listWorkspaceMembers(s.workspaceId).map((m) => ({ userId: m.user.id, name: m.user.name, mode: rows.find((r) => r.userId === m.user.id)?.mode ?? null }));
    },

    async watch(session: Session | null, formId: string, userId: string, mode: WatchMode | null): Promise<void> {
      const s = await mustEditForm(session, formId);
      if (!mode) return void (await db.delete(formWatchers).where(and(eq(formWatchers.formId, formId), eq(formWatchers.userId, userId))));
      if (!member(s.workspaceId, userId)) throw new FormError("not_found", "That person isn't in this workspace.");
      await db
        .insert(formWatchers)
        .values({ formId, userId, mode, summarisedAt: now() })
        .onConflictDoUpdate({ target: [formWatchers.formId, formWatchers.userId], set: { mode, summarisedAt: now() }, setWhere: sql`${formWatchers.mode} <> ${mode}` });
    },

    /** What a turn-off link from an email is for, or null if it's not one of ours. */
    async describeOff(token: string): Promise<string | null> {
      const o = readOff(token);
      if (!o) return null;
      if (!o.formId) return "emails about your workspace's plan limits";
      const [f] = await db.select({ title: sql<string>`${forms.draft} ->> 'title'` }).from(forms).where(eq(forms.id, o.formId));
      return `emails about responses to “${f?.title ?? "a deleted form"}”`;
    },

    /** Does what a turn-off link says. Needs no sign-in: the link is only in that person's mail. */
    async turnOff(token: string): Promise<boolean> {
      const o = readOff(token);
      if (!o) return false;
      if (o.formId) await db.delete(formWatchers).where(and(eq(formWatchers.formId, o.formId), eq(formWatchers.userId, o.userId)));
      else await db.insert(limitMailOff).values({ workspaceId: o.workspaceId!, userId: o.userId }).onConflictDoNothing();
      return true;
    },

    async limitMail(session: Session | null): Promise<boolean> {
      auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "admin");
      return !(await db.select().from(limitMailOff).where(and(eq(limitMailOff.workspaceId, session!.workspaceId), eq(limitMailOff.userId, session!.user.id)))).length;
    },
    /** For this admin only. */
    async setLimitMail(session: Session | null, on: boolean): Promise<void> {
      auth.requireWorkspaceRole(session, session?.workspaceId ?? "", "admin");
      const mine = { workspaceId: session!.workspaceId, userId: session!.user.id };
      if (on) await db.delete(limitMailOff).where(and(eq(limitMailOff.workspaceId, mine.workspaceId), eq(limitMailOff.userId, mine.userId)));
      else await db.insert(limitMailOff).values(mine).onConflictDoNothing();
    },
  };
}
export type Outbox = ReturnType<typeof createOutbox>;
