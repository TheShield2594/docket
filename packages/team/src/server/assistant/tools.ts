/**
 * What the assistant can use. Everything here runs as the person who asked,
 * through the same services as the pages, so it can't see or do more than they
 * can. Reading tools return text; the others only write a draft down.
 */
import type { Session } from "@platform/auth";
import { ModelProblem, type Tool } from "@platform/llm/model";
import { ANSWER_LABEL, isAnswer } from "../../calendar";
import { DAY, fromLocal, localInput } from "../../time";
import { kindLabel, LIMITS, PRIORITIES, TASK_STATUSES, type EntityRef } from "../../model";
import { mentionToken, outsideText } from "../../text/index";
import type { AssistantSettingsRow } from "../db/schema";
import { answerTo } from "../mail/index";
import { TeamError, type Core } from "../core";
import type { Services } from "./index";

export const ACTIONS = ["create_task", "update_task", "create_note", "chat_message", "mail_reply", "create_event", "update_event", "answer_event"] as const;
export type Action = (typeof ACTIONS)[number];

const text = (description: string) => ({ type: "string", description });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });
const taskFields = { title: text("A short title."), body: text("The description. Plain text or simple Markdown."), due_on: text("YYYY-MM-DD, or empty for no date."), assignee_id: text("The ID of a person found by search, or empty for nobody."), priority: { type: "integer", description: "0 none, 1 low, 2 high, 3 urgent." } };
const eventFields = { title: text("A short title."), starts: text("YYYY-MM-DDTHH:MM in the person's time zone."), ends: text("YYYY-MM-DDTHH:MM in the person's time zone."), location: text("The place."), details: text("The agenda or details. Plain text or simple Markdown.") };

export const TOOLS: Tool[] = [
  { name: "search", description: "Finds things whose title or text contains the words given, across every app, and people by name. Try a single distinctive word first.", input: object({ words: text("What to look for.") }, ["words"]) },
  { name: "read", description: "Reads one thing that search or a list returned.", input: object({ kind: text("Its kind."), id: text("Its ID.") }, ["kind", "id"]) },
  { name: "my_tasks", description: "Lists the person's unfinished tasks.", input: object({}) },
  { name: "events", description: "Lists calendar events between two dates.", input: object({ from: text("YYYY-MM-DD"), to: text("YYYY-MM-DD, at most 60 days later.") }, ["from", "to"]) },
  { name: "create_task", description: "Drafts a new task, which everyone in the workspace will be able to see.", input: object(taskFields, ["title"]) },
  { name: "update_task", description: "Drafts a change to a task. Give only what should change.", input: object({ id: text("The task's ID."), ...taskFields, status: { type: "string", enum: [...TASK_STATUSES] } }, ["id"]) },
  { name: "create_note", description: "Drafts a new note.", input: object({ title: text("A short title."), text: text("The note, in Markdown."), private: { type: "boolean", description: "True if only the person should see it. Use true if anything in it came from something private." } }, ["title", "text", "private"]) },
  { name: "chat_message", description: "Drafts a chat message to a channel.", input: object({ channel_id: text("The channel's ID."), text: text("The message.") }, ["channel_id", "text"]) },
  { name: "mail_reply", description: "Drafts a reply to a mail, to whoever wrote the newest message in it.", input: object({ thread_id: text("The mail's ID."), text: text("The reply, as plain text.") }, ["thread_id", "text"]) },
  { name: "create_event", description: "Drafts a new calendar event. Look at the events around it first, so it doesn't clash.", input: object({ ...eventFields, attendee_ids: { type: "array", items: { type: "string" }, description: "IDs of people in the workspace, found by search. The person asking is always included." }, private: { type: "boolean", description: "True if only the person should see it. Then nobody else can be asked to it. Use true if anything in it came from something private." } }, ["title", "starts", "ends", "private"]) },
  { name: "update_event", description: "Drafts a change to an event, such as another time. Give only what should change. For an event that repeats, it's for the one time given by at.", input: object({ id: text("The event's ID."), at: text("For one that repeats, the at that the events list gave."), ...eventFields }, ["id"]) },
  { name: "answer_event", description: "Drafts the person's answer to an event they're asked to.", input: object({ id: text("The event's ID."), at: text("For one that repeats, the at that the events list gave."), answer: { type: "string", enum: Object.keys(ANSWER_LABEL) } }, ["id", "answer"]) },
];

export const hidden = (r: Pick<EntityRef, "kind" | "isPrivate">, x: Pick<AssistantSettingsRow, "excludeMail" | "excludePrivate" | "excludeResponses">): boolean =>
  (x.excludeMail && r.kind === "thread") || (x.excludeResponses && r.kind === "response") || (x.excludePrivate && r.isPrivate === true);

/** Longer things are cut, and say so. */
const MOST = 20_000;

type Input = Record<string, unknown>;
const bad = (message: string) => new TeamError("invalid", message);

function str(input: Input, key: string, max: number): string {
  const v = input[key];
  if (typeof v !== "string" || !v.trim()) throw bad(`Give ${key}.`);
  if (v.length > max) throw bad(`${key} is too long.`);
  return v.trim();
}
function day(v: unknown, key: string): string {
  if (typeof v !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v) || !(new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v)) throw bad(`${key} must be a real date like 2026-12-31.`);
  return v;
}

/**
 * Words a model wrote, as they'll be used. Mentions become plain names, so
 * approving a draft never notifies or links anyone the draft didn't show.
 */
const own = (v: string) => outsideText(v);

export interface Draft {
  action: Action;
  args: Record<string, unknown>;
}

/** Runs one tool. `keep` writes a draft down. Throws a TeamError or AccessDenied the model can be told about. */
export async function useTool(core: Core, team: Services, s: Session, settings: AssistantSettingsRow, name: string, given: unknown, tz: string, keep: (d: Draft) => Promise<void>): Promise<string> {
  if (!TOOLS.some((t) => t.name === name)) throw bad("There's no such tool.");
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw bad("What the tool was given couldn't be read.");
  const input = given as Input;
  const show = (r: EntityRef) => ({ kind: r.kind, id: r.id, title: r.title, ...(r.detail && r.kind !== "user" ? { detail: r.detail } : {}), link: mentionToken({ kind: r.kind, id: r.id, label: r.title }) });
  /** Found as the person asking, then checked against what admins keep from the assistant. */
  async function look(kind: string, id: string): Promise<EntityRef> {
    const ref = await core.mustSee(s, { kind, id });
    if (hidden(ref, settings)) throw new TeamError("not_found", "That doesn't exist, or you can't see it.");
    return ref;
  }
  function taskPatch(): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    if (input.title !== undefined) out.title = own(str(input, "title", LIMITS.title));
    if (typeof input.body === "string") out.body = own(input.body).slice(0, LIMITS.body);
    if (input.due_on !== undefined && input.due_on !== null) out.dueOn = input.due_on === "" ? null : day(input.due_on, "due_on");
    if (input.assignee_id !== undefined && input.assignee_id !== null) out.assigneeId = core.mustBeMember(s, String(input.assignee_id) || null);
    if (input.priority !== undefined && input.priority !== null) {
      if (!Number.isInteger(input.priority) || !PRIORITIES[input.priority as number]) throw bad("priority must be 0 to 3.");
      out.priority = input.priority;
    }
    return out;
  }
  /** What a draft changes about an event, with times as moments. */
  function eventPatch(): Record<string, string> {
    const out: Record<string, string> = {};
    if (input.title !== undefined) out.title = own(str(input, "title", LIMITS.title));
    if (typeof input.location === "string") out.location = own(input.location).trim().slice(0, LIMITS.title);
    if (typeof input.details === "string") out.body = own(input.details).trim().slice(0, LIMITS.body);
    for (const [k, key] of [["startsAt", "starts"], ["endsAt", "ends"]] as const)
      if (input[key] !== undefined) {
        const d = fromLocal(str(input, key, 40), tz);
        if (Number.isNaN(d.getTime())) throw bad(`${key} must be a real time like 2026-12-31T09:30.`);
        out[k] = d.toISOString();
      }
    if (out.startsAt && out.endsAt && out.endsAt <= out.startsAt) throw bad("It has to end after it starts.");
    return out;
  }
  /** The event, at the time that's meant when it repeats. */
  async function eventAt() {
    const { id } = await look("event", str(input, "id", 200));
    const when = typeof input.at === "string" && input.at ? new Date(input.at) : undefined;
    const got = await team.events.get(s, id, when);
    if (got.event.rule && !when) throw bad("That event repeats. Give at, from the events list, to say which time is meant.");
    return got;
  }
  const drafted = async (d: Draft) => {
    await keep(d);
    return "Drafted. Nothing has happened yet: the person will see the draft under your answer, and it's done only if they approve it.";
  };

  switch (name) {
    case "search": {
      const found = (await core.search(s, str(input, "words", 200), 8)).filter((r) => !hidden(r, settings));
      return found.length ? JSON.stringify(found.map(show)) : "Nothing found.";
    }
    case "read": {
      const ref = await look(str(input, "kind", 50), str(input, "id", 200));
      const said = (await core.read(s, ref))?.text;
      if (!said) return JSON.stringify({ ...show(ref), text: "There's nothing more that can be read here." });
      return JSON.stringify({ ...show(ref), text: said.length > MOST ? `${said.slice(0, MOST)}\n[The rest was left out: it's too long.]` : said });
    }
    case "my_tasks":
      return JSON.stringify((await team.tasks.list(s, { assignee: "me" })).slice(0, 100).map((t) => ({ kind: "task", id: t.id, title: t.title, status: t.status, priority: PRIORITIES[t.priority], due: t.dueOn, link: mentionToken({ kind: "task", id: t.id, label: t.title }) })));
    case "events": {
      const from = new Date(`${day(input.from, "from")}T00:00:00Z`);
      const to = new Date(`${day(input.to, "to")}T23:59:59Z`);
      if (to < from || to.getTime() - from.getTime() > 61 * 86_400_000) throw bad("Ask for at most 60 days, with the earlier date first.");
      const all = await team.events.between(s, from, to);
      return JSON.stringify(all.filter((e) => !hidden({ kind: "event", isPrivate: e.ownerId !== null || e.teamCalendarId !== null }, settings)).slice(0, 100).map((e) => ({ kind: "event", id: e.id, title: e.title, starts: e.startsAt.toISOString(), ends: e.endsAt.toISOString(), ...(e.allDay ? {} : { starts_local: localInput(e.startsAt, tz) }), all_day: e.allDay, at: e.rule ? e.at?.toISOString() : undefined, answer: e.answer ?? undefined, where: e.location || undefined, link: mentionToken({ kind: "event", id: e.id, label: e.title }) })));
    }
    case "create_task":
      core.allow(s, "editor");
      str(input, "title", LIMITS.title);
      return drafted({ action: name, args: taskPatch() });
    case "update_task": {
      core.allow(s, "editor");
      const { id } = await look("task", str(input, "id", 200));
      const patch = taskPatch();
      if (input.status !== undefined) {
        if (!TASK_STATUSES.includes(input.status as never)) throw bad(`status must be one of ${TASK_STATUSES.join(", ")}.`);
        patch.status = input.status;
      }
      const now = (await team.tasks.get(s, id)).task as unknown as Record<string, unknown>;
      for (const k of Object.keys(patch)) if (patch[k] === now[k]) delete patch[k];
      if (!Object.keys(patch).length) throw bad("That wouldn't change anything.");
      return drafted({ action: name, args: { id, patch, was: Object.fromEntries(Object.keys(patch).map((k) => [k, now[k]])) } });
    }
    case "create_note":
      core.allow(s, "editor");
      return drafted({ action: name, args: { title: own(str(input, "title", LIMITS.title)), text: own(str(input, "text", LIMITS.body * 5)), isPrivate: input.private !== false } });
    case "chat_message": {
      const { id } = await look("channel", str(input, "channel_id", 200));
      return drafted({ action: name, args: { channelId: id, text: own(str(input, "text", LIMITS.body)) } });
    }
    case "mail_reply": {
      core.allow(s, "editor");
      const { id } = await look("thread", str(input, "thread_id", 200));
      const { mailbox, messages } = await team.mail.thread(s, id);
      if (!mailbox.mine) throw bad(`The person can read this ${kindLabel("thread")}, but can't answer it.`);
      // Who it goes to comes from the mail itself. The model has no say in it.
      const last = messages.filter((m) => m.state === "received").at(-1);
      if (!last) throw bad("Nobody has written in this mail yet, so there's no one to reply to.");
      return drafted({ action: name, args: { threadId: id, mailboxId: mailbox.id, to: answerTo(last, mailbox.address).map((a) => a.address).join(", "), text: own(str(input, "text", LIMITS.body)) } });
    }
    case "create_event": {
      core.allow(s, "editor");
      const args = eventPatch();
      if (!args.title || !args.startsAt || !args.endsAt) throw bad("Give title, starts and ends.");
      const asked = input.attendee_ids === undefined ? [] : input.attendee_ids;
      if (!Array.isArray(asked) || asked.length > 100) throw bad("attendee_ids must be a list of IDs.");
      const attendees = [...new Set([s.user.id, ...asked.map((id) => core.mustBeMember(s, String(id))!)])];
      const isPrivate = input.private !== false;
      if (isPrivate && attendees.length > 1) throw bad("Nobody else can be asked to a private event. Set private to false if colleagues may see it.");
      return drafted({ action: name, args: { ...args, attendees, isPrivate, tz } });
    }
    case "update_event": {
      core.allow(s, "editor");
      const { event: e, calendar, guests, locked } = await eventAt();
      if (locked || (calendar && (!calendar.mine || calendar.locked))) throw bad("The person can't change that event here.");
      if (e.allDay && (input.starts !== undefined || input.ends !== undefined)) throw bad("That event lasts all day. Its days can't be changed this way.");
      const patch = eventPatch();
      // Given only a new start, it stays as long as it was.
      if (patch.startsAt && !patch.endsAt) patch.endsAt = new Date(Date.parse(patch.startsAt) + e.endsAt.getTime() - e.startsAt.getTime()).toISOString();
      if (patch.body !== undefined && calendar?.keepBody) throw bad("The details of that event can't be changed here.");
      const now: Record<string, string> = { title: e.title, location: e.location, body: e.body, startsAt: e.startsAt.toISOString(), endsAt: e.endsAt.toISOString() };
      if ((patch.endsAt ?? now.endsAt!) <= (patch.startsAt ?? now.startsAt!) || Date.parse(patch.endsAt ?? now.endsAt!) - Date.parse(patch.startsAt ?? now.startsAt!) > 60 * DAY) throw bad("It has to end after it starts, within 60 days.");
      for (const k of Object.keys(patch)) if (patch[k] === now[k]) delete patch[k];
      if (!Object.keys(patch).length) throw bad("That wouldn't change anything.");
      return drafted({ action: name, args: { id: e.id, at: e.rule ? e.at!.toISOString() : null, tz, patch, was: Object.fromEntries(Object.keys(patch).map((k) => [k, now[k]])), told: guests.length > 0 || !!calendar?.guests.length } });
    }
    case "answer_event": {
      const { event: e, answer, calendar } = await eventAt();
      if (typeof input.answer !== "string" || !isAnswer(input.answer)) throw bad("answer must be accepted, tentative or declined.");
      const now = calendar?.answer ?? answer;
      if (!now) throw bad("The person isn't asked to that event.");
      if (now === input.answer) throw bad("That's what they've answered already.");
      return drafted({ action: name, args: { id: e.id, at: e.rule ? e.at!.toISOString() : null, tz, answer: input.answer, was: now, outside: !!calendar?.answer } });
    }
  }
  throw new ModelProblem("There's no such tool.");
}
