/** What the assistant would like to do: how it's shown, changed and, once approved, done. */
import type { Session } from "@platform/auth";
import { ANSWER_LABEL, type Answer } from "../../calendar";
import { LIMITS, PRIORITIES, TASK_STATUS_LABEL, TASK_STATUSES, type EntityRef, type TaskStatus } from "../../model";
import type { CellValue } from "../../table";
import { fromLocal, localInput, timeOnly } from "../../time";
import { TeamError, type Core } from "../core";
import type { AssistantDraftRow } from "../db/schema";
import type { Revision } from "../events";
import type { Services } from "./index";
import { eventPatch, MOST_SUBTASKS, own, ownIn, spacedLike, str, taskPatch, type Action, type Input } from "./tools";

/** How a line of a draft can be changed before it's approved. */
export interface DraftField {
  name: string;
  type: "line" | "long" | "date" | "datetime" | "select";
  value: string;
  options?: { value: string; label: string }[] | undefined;
}
export interface DraftLine {
  label: string;
  was?: string | undefined;
  text: string;
  /** Left out for what can't be changed here. */
  field?: DraftField | undefined;
}
export interface DraftView {
  id: string;
  status: AssistantDraftRow["status"];
  /** What approving it does, such as "Send a reply". */
  what: string;
  about?: EntityRef | undefined;
  lines: DraftLine[];
  /** Set when it's one of several to choose from. */
  variant?: string | undefined;
  seenBy: string;
  decidedAt: Date | null;
  made?: EntityRef | undefined;
}

/** One cell of a row, as `readValues` gives it. */
interface RowValue {
  id: string;
  label: string;
  value: CellValue | null;
  text: string;
  was: CellValue | null;
  wasText: string;
}

export function createDrafts(core: Core, team: Services) {
  /** A draft as whoever asked for it may see it now. */
  async function show(s: Session, d: AssistantDraftRow): Promise<DraftView> {
    const a = d.args as Record<string, never>;
    const see = async (kind: string | null, id: string | null) => (kind && id ? (await core.resolve(s, [{ kind, id }])).get(`${kind}:${id}`) : undefined);
    const pending = d.status === "pending";
    const field = (name: string, type: DraftField["type"], value: unknown, options?: DraftField["options"]) => (pending ? { field: { name, type, value: value === null || value === undefined ? "" : String(value), options } } : {});
    const EVENT: Record<string, string> = { title: "Title", startsAt: "Starts", endsAt: "Ends", location: "Where", body: "Details" };
    const sayEvent = (k: string, v: unknown, tz: string) => (!v ? "None" : k === "startsAt" || k === "endsAt" ? `${new Intl.DateTimeFormat("en-GB", { weekday: "short", day: "numeric", month: "short", year: "numeric", timeZone: tz }).format(new Date(String(v)))}, ${timeOnly(new Date(String(v)), tz, core.auth.clockOf(s.user.id))} (${tz.replaceAll("_", " ")})` : String(v));
    const whichTime = () => (a.at ? [{ label: "Which time", text: sayEvent("startsAt", a.at, a.tz!) }] : []);
    const EVENT_FIELD: Record<string, [name: string, type: DraftField["type"]]> = { title: ["title", "line"], startsAt: ["starts", "datetime"], endsAt: ["ends", "datetime"], location: ["location", "line"], body: ["details", "long"] };
    const eventField = (k: string, v: unknown, tz: string) => field(...EVENT_FIELD[k]!, k === "startsAt" || k === "endsAt" ? localInput(new Date(String(v)), tz) : v);
    const eventLines = (o: Record<string, unknown>, tz: string): DraftLine[] => Object.keys(EVENT).flatMap((k) => (k in o ? [{ label: EVENT[k]!, text: sayEvent(k, o[k], tz), ...eventField(k, o[k], tz) }] : []));
    const base = { id: d.id, status: d.status, decidedAt: d.decidedAt, variant: a.variant as string | undefined, made: d.madeKind === "mail" ? undefined : await see(d.madeKind, d.madeId) };
    const patch = (d.action === "create_task" ? a : (a.patch ?? {})) as Record<string, unknown>;
    const projects = "projectId" in patch ? await team.tasks.projects(s) : [];
    const FIELD: Record<string, string> = { title: "Title", body: "Description", status: "Status", dueOn: "Due", assigneeId: "Assigned to", priority: "Priority", projectId: "Project" };
    const project = (id: unknown) => projects.find((p) => p.id === id)?.name ?? "Another project";
    const say = (k: string, v: unknown): string =>
      v === null || v === undefined || v === "" ? "None" : k === "assigneeId" ? (core.nameOf(s, String(v)) ?? "") : k === "status" ? TASK_STATUS_LABEL[v as TaskStatus] : k === "priority" ? PRIORITIES[v as number]! : k === "projectId" ? project(v) : String(v);
    const none = { value: "", label: "None" };
    /** With what's chosen, even if it can't be any more, or saving something else would quietly take it away. */
    const withNow = (v: unknown, label: string, all: { value: string; label: string }[]) => (!v || all.some((o) => o.value === v) ? all : [...all, { value: String(v), label }]);
    const taskField = (k: string, v: unknown) => {
      switch (k) {
        case "title":
          return field("title", "line", v);
        case "body":
          return field("body", "long", v);
        case "dueOn":
          return field("due_on", "date", v);
        case "status":
          return field("status", "select", v, TASK_STATUSES.map((x) => ({ value: x, label: TASK_STATUS_LABEL[x] })));
        case "priority":
          return field("priority", "select", v, PRIORITIES.map((label, i) => ({ value: String(i), label })));
        case "assigneeId":
          return field("assignee_id", "select", v, withNow(v, say(k, v), [none, ...core.members(s).map((m) => ({ value: m.user.id, label: m.user.name }))]));
        case "projectId":
          return field("project_id", "select", v, withNow(v, say(k, v), [none, ...projects.map((p) => ({ value: p.id, label: p.name }))]));
      }
      return {};
    };
    // In the same order each time: the database doesn't keep one.
    const given = (o: Record<string, unknown>) => Object.keys(FIELD).flatMap((k) => (k in o ? [[k, o[k]] as const] : []));
    const everyone = "Everyone in the workspace";
    switch (d.action as Action) {
      case "create_task":
        return { ...base, what: "Add a task", lines: given(a).map(([k, v]) => ({ label: FIELD[k]!, text: say(k, v), ...taskField(k, v) })), seenBy: a.isPrivate ? "Only you" : everyone };
      case "update_task": {
        const about = await see("task", a.id ?? null);
        return { ...base, what: "Change a task", about, lines: given(a.patch ?? {}).map(([k, v]) => ({ label: FIELD[k]!, was: say(k, (a.was as unknown as Record<string, unknown>)[k]), text: say(k, v), ...taskField(k, v) })), seenBy: about?.isPrivate ? "Only you" : everyone };
      }
      case "create_note":
        return { ...base, what: "Add a note", lines: a.title ? [{ label: "Title", text: a.title, ...field("title", "line", a.title) }, { label: "Text", text: a.text!, ...field("text", "long", a.text) }] : [], seenBy: a.isPrivate === false ? everyone : "Only you" };
      case "create_subtasks": {
        const titles = (a.titles ?? []) as string[];
        const about = await see("task", a.id ?? null);
        return { ...base, what: "Add subtasks", about, lines: titles.length ? [{ label: titles.length === 1 ? "Subtask" : `${titles.length} subtasks, one on each line`, text: titles.join("\n"), ...field("titles", "long", titles.join("\n")) }] : [], seenBy: about?.isPrivate ? "Only you" : everyone };
      }
      case "append_note":
      case "rewrite_note": {
        const about = await see("note", a.id ?? null);
        return { ...base, what: d.action === "append_note" ? "Add to a note" : "Rewrite part of a note", about, lines: a.text ? [{ label: d.action === "append_note" ? "Added at the end" : "Text", was: a.was, text: a.text, ...field("text", "long", a.text) }] : [], seenBy: about?.isPrivate ? "You, and anyone you've shared that note with" : everyone };
      }
      case "chat_message": {
        const about = await see("channel", a.channelId ?? null);
        return { ...base, what: a.parentId ? "Reply in a chat thread" : "Send a chat message", about, lines: a.text ? [{ label: "Message", text: a.text, ...field("text", "long", a.text) }] : [], seenBy: about?.isPrivate ? "The people in that conversation" : everyone };
      }
      case "mail_reply":
        return { ...base, what: "Send a mail", about: await see("thread", a.threadId ?? null), lines: a.text ? [{ label: "To", text: a.to! }, { label: "Message", text: a.text, ...field("text", "long", a.text) }] : [], seenBy: "Whoever it's sent to, and anyone who can see the mailbox" };
      case "compose_mail": {
        const box = a.mailboxId ? (await team.mail.mailboxes(s)).find((b) => b.id === a.mailboxId) : undefined;
        return { ...base, what: "Send a new mail", lines: a.text ? [{ label: "From", text: box ? `${box.name} (${box.address})` : "A mailbox you can't use any more" }, { label: "To", text: a.to!, ...field("to", "line", a.to) }, { label: "Subject", text: a.subject!, ...field("subject", "line", a.subject) }, { label: "Message", text: a.text, ...field("text", "long", a.text) }] : [], seenBy: "Whoever it's sent to, and anyone who can see the mailbox" };
      }
      case "create_event":
        return { ...base, what: "Add an event", lines: a.title ? [...eventLines(a, a.tz!), { label: "Who", text: (a.attendees as unknown as string[]).map((id) => core.nameOf(s, id)).filter(Boolean).join(", ") }] : [], seenBy: a.isPrivate === false ? everyone : "Only you" };
      case "update_event": {
        const about = await see("event", a.id ?? null);
        const was = (a.was ?? {}) as Record<string, unknown>;
        return { ...base, what: a.at ? "Change one time of an event" : "Change an event", about, lines: a.patch ? [...whichTime(), ...Object.keys(EVENT).flatMap((k) => (k in (a.patch as unknown as object) ? [{ label: EVENT[k]!, was: sayEvent(k, was[k], a.tz!), text: sayEvent(k, patch[k], a.tz!), ...eventField(k, patch[k], a.tz!) }] : []))] : [], seenBy: `${about?.isPrivate ? "Only you" : everyone}${a.told ? ", and its guests, who are sent the change" : ""}` };
      }
      case "answer_event":
        return { ...base, what: a.at ? "Answer about one time of an event" : "Answer about an event", about: await see("event", a.id ?? null), lines: a.answer ? [...whichTime(), { label: "Coming", was: a.was === "asked" ? "No answer" : ANSWER_LABEL[a.was as unknown as Answer], text: ANSWER_LABEL[a.answer as unknown as Answer] }] : [], seenBy: a.outside ? "Whoever invited you" : everyone };
      case "create_row":
      case "update_row": {
        const making = d.action === "create_row";
        const cells = (a.values ?? []) as RowValue[];
        return { ...base, what: making ? "Add a row" : "Change a row", about: making ? await see("database", a.databaseId ?? null) : await see("row", a.id ?? null), lines: cells.map((v) => ({ label: v.label, ...(making ? {} : { was: v.wasText || "None" }), text: v.text || "None", ...field(`value:${v.id}`, v.text.includes("\n") || v.text.length > 100 ? "long" : "line", v.text) })), seenBy: everyone };
      }
      case "snooze_notifications":
      case "archive_notifications": {
        const all = await Promise.all(((a.ids ?? []) as string[]).map((id) => team.inbox.get(s, id)));
        const lines: DraftLine[] = all.length ? [{ label: all.length === 1 ? "Notification" : `${all.length} notifications`, text: all.map((n) => (n ? `${n.about.title}${n.actorName ? ` (${n.actorName})` : ""}` : "One that's gone")).join("\n") }] : [];
        if (a.until) lines.push({ label: "Until", text: sayEvent("startsAt", a.until, a.tz!), ...field("until", "datetime", localInput(new Date(a.until), a.tz!)) });
        return { ...base, what: d.action === "snooze_notifications" ? "Snooze notifications" : "Mark notifications as done", lines, seenBy: "Only you" };
      }
    }
  }

  /** Does what a draft says, as the person approving it. Returns what it made or changed. */
  async function carryOut(s: Session, d: AssistantDraftRow, today?: string): Promise<{ kind: string; id: string }> {
    const a = d.args as Record<string, never>;
    switch (d.action as Action) {
      case "create_task":
        return { kind: "task", id: (await team.tasks.create(s, d.args as unknown as { title: string })).id };
      case "update_task": {
        const now = (await team.tasks.get(s, a.id!)).task as unknown as Record<string, unknown>;
        if (Object.entries(a.was as unknown as Record<string, unknown>).some(([k, v]) => now[k] !== v)) throw new TeamError("conflict", "The task has changed since this was drafted. Reject this and ask again.");
        await team.tasks.update(s, a.id!, a.patch!, today ? { today } : {});
        return { kind: "task", id: a.id! };
      }
      case "create_note":
        return { kind: "note", id: (await team.notes.create(s, { title: a.title!, text: a.text!, isPrivate: a.isPrivate })).id };
      case "create_subtasks":
        await team.tasks.addSubtasks(s, a.id!, a.titles!);
        return { kind: "task", id: a.id! };
      case "append_note":
        await team.notes.addText(s, a.id!, a.text!);
        return { kind: "note", id: a.id! };
      case "rewrite_note":
        await team.notes.replaceText(s, a.id!, a.was!, a.text!);
        return { kind: "note", id: a.id! };
      case "chat_message":
        return { kind: "message", id: (await team.chat.post(s, a.channelId!, a.text!, a.parentId)).id };
      case "mail_reply":
        return { kind: "mail", id: (await team.mail.compose(s, { mailboxId: a.mailboxId!, threadId: a.threadId!, to: a.to!, subject: "", text: a.text! })).id };
      case "compose_mail":
        return { kind: "mail", id: (await team.mail.compose(s, { mailboxId: a.mailboxId!, to: a.to!, subject: a.subject!, text: a.text! })).id };
      case "create_event":
        return { kind: "event", id: (await team.events.create(s, { title: a.title!, body: a.body, location: a.location, startsAt: new Date(a.startsAt!), endsAt: new Date(a.endsAt!), tz: a.tz, attendees: a.attendees, isPrivate: a.isPrivate })).id };
      case "update_event": {
        const at = a.at ? new Date(a.at) : undefined;
        const p = a.patch as unknown as Partial<Record<"title" | "location" | "body" | "startsAt" | "endsAt", string>>;
        const revision: Revision = (e, guests) => {
          const now: Record<string, unknown> = { title: e.title, location: e.location, body: e.body, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString() };
          if (Object.entries(a.was as unknown as Record<string, unknown>).some(([k, v]) => now[k] !== v)) throw new TeamError("conflict", "The event has changed since this was drafted. Reject this and ask again.");
          // The draft said who'd hear of it.
          if (!a.told && (guests.length || e.remote?.guests?.length)) throw new TeamError("conflict", "Guests have been invited since this was drafted, and they'd be sent the change. Reject this and ask again.");
          return { title: p.title ?? e.title, body: p.body ?? e.body, location: p.location ?? e.location, startsAt: p.startsAt ? new Date(p.startsAt) : e.startsAt, endsAt: p.endsAt ? new Date(p.endsAt) : e.endsAt, attendees: e.attendees };
        };
        const { id } = await team.events.revise(s, a.id!, revision, at ? { scope: "this", at } : {});
        return { kind: "event", id };
      }
      case "answer_event":
        if (a.outside) await team.calendars.answer(s, a.id!, a.answer!);
        else await team.events.answer(s, a.id!, a.answer!, { at: a.at ? new Date(a.at) : undefined });
        return { kind: "event", id: a.id! };
      case "create_row": {
        const cells = a.values as unknown as RowValue[];
        const data = Object.fromEntries(cells.filter((v) => v.id !== "name").map((v) => [v.id, v.value]));
        return { kind: "row", id: (await team.databases.addRow(s, a.databaseId!, { name: cells.find((v) => v.id === "name")?.text ?? "", data })).id };
      }
      case "update_row": {
        const cells = a.values as unknown as RowValue[];
        await team.databases.setCells(s, a.databaseId!, a.id!, Object.fromEntries(cells.map((v) => [v.id, v.value])), Object.fromEntries(cells.map((v) => [v.id, v.was])));
        return { kind: "row", id: a.id! };
      }
      case "snooze_notifications":
        await team.inbox.snooze(s, a.ids!, new Date(a.until!));
        return { kind: "notification", id: a.ids![0]! };
      case "archive_notifications":
        await team.inbox.setDone(s, a.ids!, true);
        return { kind: "notification", id: a.ids![0]! };
    }
  }

  /** What a draft would do with some of it changed by the person it's for. Only what `show` gives a field for can be. */
  async function revise(s: Session, d: AssistantDraftRow, given: Record<string, string>): Promise<Record<string, unknown>> {
    const fields = (await show(s, d)).lines.flatMap((l) => (l.field ? [l.field] : []));
    if (!fields.length) throw new TeamError("invalid", "There's nothing to change in that draft.");
    const a = d.args as Record<string, unknown>;
    // Whatever wasn't given stays as it is.
    const input: Input = Object.fromEntries(fields.map((f) => [f.name, given[f.name] ?? f.value]));
    for (const f of fields) if (f.options && !f.options.some((o) => o.value === input[f.name])) throw new TeamError("invalid", "Choose one from the list.");
    if (typeof input.priority === "string") input.priority = Number(input.priority);
    switch (d.action as Action) {
      case "create_task":
        return { ...a, ...taskPatch(core, s, input) };
      case "update_task":
        return { ...a, patch: { ...taskPatch(core, s, input, String((a.patch as { body?: string }).body ?? "")), ...(input.status ? { status: input.status } : {}) } };
      case "create_note":
        return { ...a, title: own(str(input, "title", LIMITS.title)), text: own(str(input, "text", LIMITS.body * 5)) };
      case "rewrite_note":
        return { ...a, text: spacedLike(String(a.was ?? ""), ownIn(str(input, "text", LIMITS.body * 5), `${String(a.text)}\n${String(a.was ?? "")}`)) };
      case "append_note":
        return { ...a, text: ownIn(str(input, "text", LIMITS.body * 5), `${String(a.text)}\n${String(a.was ?? "")}`) };
      case "create_subtasks": {
        const titles = String(input.titles).split("\n").map((t) => own(t.replace(/^\s*(?:[-*]|\d+[.)])\s+/, ""))).filter(Boolean);
        if (!titles.length || titles.length > MOST_SUBTASKS || titles.some((t) => t.length > LIMITS.title)) throw new TeamError("invalid", `Give between 1 and ${MOST_SUBTASKS} short titles, one on each line.`);
        return { ...a, titles };
      }
      case "chat_message":
      case "mail_reply":
        return { ...a, text: own(str(input, "text", LIMITS.body)) };
      case "compose_mail":
        return { ...a, to: str(input, "to", 2_000), subject: own(str(input, "subject", LIMITS.title)), text: own(str(input, "text", LIMITS.body)) };
      case "create_event":
        return { ...a, ...eventPatch(input, String(a.tz)) };
      case "update_event":
        return { ...a, patch: eventPatch(input, String(a.tz)) };
      case "create_row":
      case "update_row": {
        const now = a.values as RowValue[];
        // As it's shown isn't always all of it, so what wasn't touched isn't read again.
        const touched = fields.filter((f) => input[f.name] !== f.value).map((f) => [f.name.slice("value:".length), own(String(input[f.name]))]);
        const read = await team.databases.readValues(s, String(a.databaseId), d.action === "update_row" ? String(a.id) : null, Object.fromEntries(touched));
        return { ...a, values: now.map((v) => ({ ...(read.find((r) => r.id === v.id) ?? v), was: v.was, wasText: v.wasText })) };
      }
      case "snooze_notifications": {
        const until = fromLocal(str(input, "until", 40), String(a.tz));
        if (!(until.getTime() > Date.now())) throw new TeamError("invalid", "Choose a time that's still to come.");
        return { ...a, until: until.toISOString() };
      }
      default:
        throw new TeamError("invalid", "There's nothing to change in that draft.");
    }
  }

  return { show, carryOut, revise };
}
