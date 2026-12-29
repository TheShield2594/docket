/**
 * What the assistant can use. Everything here runs as the person who asked,
 * through the same services as the pages, so it can't see or do more than they
 * can. Reading tools return text; the others only write a draft down.
 */
import type { Session } from "@platform/auth";
import { ModelProblem, type Tool } from "@platform/llm/model";
import { addressesIn, linksFrom } from "../../assistant-text";
import { ANSWER_LABEL, isAnswer } from "../../calendar";
import { DAY, fromLocal, localInput } from "../../time";
import { kindLabel, LIMITS, PRIORITIES, TASK_STATUSES, type EntityRef } from "../../model";
import { mentionToken, outsideText } from "../../text/index";
import type { AssistantSettingsRow } from "../db/schema";
import { answerTo } from "../mail/index";
import { TeamError, type Core } from "../core";
import { emailsOf } from "../contacts";
import { sameValue } from "../../table";
import type { Services } from "./index";

export const ACTIONS = ["create_task", "update_task", "create_subtasks", "create_note", "append_note", "rewrite_note", "chat_message", "mail_reply", "compose_mail", "create_event", "update_event", "answer_event", "create_row", "update_row", "snooze_notifications", "archive_notifications"] as const;
export type Action = (typeof ACTIONS)[number];

const text = (description: string) => ({ type: "string", description });
const object = (properties: Record<string, unknown>, required: string[] = []) => ({ type: "object" as const, properties, required, additionalProperties: false });
const taskFields = { title: text("A short title."), body: text("The description. Plain text or simple Markdown."), due_on: text("YYYY-MM-DD, or empty for no date."), assignee_id: text("The ID of a person found by search, or empty for nobody."), priority: { type: "integer", description: "0 none, 1 low, 2 high, 3 urgent." }, project_id: text("The ID of a project from list_projects, or empty for none.") };
const ids = (description: string) => ({ type: "array", items: { type: "string" }, description });
const variant = text("Only when drafting several to choose from: a short name for this one. Approving one rejects the others.");
const values = { type: "object", description: "What goes in the row's fields, as text, by the name of the field. Look at the database first for its fields and choices.", additionalProperties: { type: "string" } };
const eventFields = { title: text("A short title."), starts: text("YYYY-MM-DDTHH:MM in the person's time zone."), ends: text("YYYY-MM-DDTHH:MM in the person's time zone."), location: text("The place."), details: text("The agenda or details. Plain text or simple Markdown.") };

export const TOOLS: Tool[] = [
  { name: "search", description: "Finds things whose title or text contains the words given, across every app, and people by name. Try a single distinctive word first.", input: object({ words: text("What to look for.") }, ["words"]) },
  { name: "read", description: "Reads one thing that search or a list returned.", input: object({ kind: text("Its kind."), id: text("Its ID.") }, ["kind", "id"]) },
  { name: "my_tasks", description: "Lists the person's unfinished tasks.", input: object({}) },
  { name: "events", description: "Lists calendar events between two dates.", input: object({ from: text("YYYY-MM-DD"), to: text("YYYY-MM-DD, at most 60 days later.") }, ["from", "to"]) },
  { name: "find_time", description: "Finds times when the person, and any colleagues given, are all free.", input: object({ people_ids: ids("IDs of colleagues, found by search. The person asking is always included."), minutes: { type: "integer", description: "How long it takes. 30 if left out." }, from: text("The first day to look at, YYYY-MM-DD."), days: { type: "integer", description: "How many days to look at, 14 at most." } }, ["from", "days"]) },
  { name: "list_projects", description: "Lists the projects tasks can be in.", input: object({}) },
  { name: "list_chats", description: "Lists the channels and conversations the person can see.", input: object({}) },
  { name: "list_contacts", description: "Lists contacts, by name.", input: object({ words: text("Only ones with these words.") }) },
  { name: "list_notes", description: "Lists notes, the latest changed first.", input: object({ words: text("Only ones with these words.") }) },
  { name: "list_databases", description: "Lists the databases.", input: object({}) },
  { name: "database", description: "Shows a database's fields, their choices, and its first rows. Use read for what's in a row.", input: object({ id: text("The database's ID.") }, ["id"]) },
  { name: "notifications", description: "Lists what's waiting in the person's inbox.", input: object({}) },
  { name: "create_task", description: "Drafts a new task. Everyone in the workspace can see it, unless it's private.", input: object({ ...taskFields, private: { type: "boolean", description: "True if only the person should see it. Then nobody else can have it. Use true if anything in it came from something private." } }, ["title"]) },
  { name: "update_task", description: "Drafts a change to a task. Give only what should change.", input: object({ id: text("The task's ID."), ...taskFields, status: { type: "string", enum: [...TASK_STATUSES] } }, ["id"]) },
  { name: "create_subtasks", description: "Drafts subtasks of a task, all at once.", input: object({ task_id: text("The task's ID."), titles: ids("A short title for each, in order.") }, ["task_id", "titles"]) },
  { name: "create_note", description: "Drafts a new note.", input: object({ title: text("A short title."), text: text("The note, in Markdown."), private: { type: "boolean", description: "True if only the person should see it. Use true if anything in it came from something private." } }, ["title", "text", "private"]) },
  { name: "append_note", description: "Drafts something to add at the end of a note.", input: object({ note_id: text("The note's ID."), text: text("What to add, in Markdown.") }, ["note_id", "text"]) },
  { name: "rewrite_note", description: "Drafts new words for a passage of a note.", input: object({ note_id: text("The note's ID."), find: text("The passage to replace, exactly as it's written. Leave it out for what the person has selected or, if they haven't, the whole note."), text: text("What goes in its place, in Markdown.") }, ["note_id", "text"]) },
  { name: "chat_message", description: "Drafts a chat message to a channel, or a reply in a thread.", input: object({ channel_id: text("The channel's ID. Not needed with message_id."), message_id: text("To reply in a thread: the ID of a message in it."), text: text("The message."), variant }, ["text"]) },
  { name: "mail_reply", description: "Drafts a reply to a mail, to whoever wrote the newest message in it.", input: object({ thread_id: text("The mail's ID."), text: text("The reply, as plain text."), variant }, ["thread_id", "text"]) },
  { name: "compose_mail", description: "Drafts a new mail. It can only go to colleagues, contacts, and addresses the person typed themselves.", input: object({ to_ids: ids("IDs of colleagues or contacts."), to_addresses: ids("Addresses the person gave in their question."), subject: text("The subject."), text: text("The mail, as plain text.") }, ["subject", "text"]) },
  { name: "create_event", description: "Drafts a new calendar event. Look at the events around it first, so it doesn't clash.", input: object({ ...eventFields, attendee_ids: { type: "array", items: { type: "string" }, description: "IDs of people in the workspace, found by search. The person asking is always included." }, private: { type: "boolean", description: "True if only the person should see it. Then nobody else can be asked to it. Use true if anything in it came from something private." } }, ["title", "starts", "ends", "private"]) },
  { name: "update_event", description: "Drafts a change to an event, such as another time. Give only what should change. For an event that repeats, it's for the one time given by at.", input: object({ id: text("The event's ID."), at: text("For one that repeats, the at that the events list gave."), ...eventFields }, ["id"]) },
  { name: "answer_event", description: "Drafts the person's answer to an event they're asked to.", input: object({ id: text("The event's ID."), at: text("For one that repeats, the at that the events list gave."), answer: { type: "string", enum: Object.keys(ANSWER_LABEL) } }, ["id", "answer"]) },
  { name: "create_row", description: "Drafts a new row in a database, which everyone in the workspace will be able to see.", input: object({ database_id: text("The database's ID."), name: text("The row's name."), values }, ["database_id", "name"]) },
  { name: "update_row", description: "Drafts a change to a row of a database. Give only what should change.", input: object({ id: text("The row's ID."), values }, ["id", "values"]) },
  { name: "snooze_notifications", description: "Drafts putting notifications off until later.", input: object({ ids: ids("Their IDs, from notifications."), until: text("YYYY-MM-DDTHH:MM in the person's time zone.") }, ["ids", "until"]) },
  { name: "archive_notifications", description: "Drafts marking notifications as done.", input: object({ ids: ids("Their IDs, from notifications.") }, ["ids"]) },
];

export const hidden = (r: Pick<EntityRef, "kind" | "isPrivate">, x: Pick<AssistantSettingsRow, "excludeMail" | "excludePrivate" | "excludeResponses">): boolean =>
  (x.excludeMail && r.kind === "thread") || (x.excludeResponses && r.kind === "response") || (x.excludePrivate && r.isPrivate === true);

/** Longer things are cut, and say so. */
export const MOST = 20_000;
/** How many a list shows. */
const LISTED = 100;
export const MOST_SUBTASKS = 20;

export type Input = Record<string, unknown>;
const bad = (message: string) => new TeamError("invalid", message);

export function str(input: Input, key: string, max: number): string {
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
export const own = (v: string) => outsideText(v);

/** Notes have links in them. Only ones that were there already are kept. */
export const ownIn = (v: string, source: string) => linksFrom(v, source).trim();

/** New words with the space the old ones had around them, so what's next to them stays apart. */
export const spacedLike = (was: string, words: string): string => `${/^\s*/.exec(was)![0]}${words.trim()}${/\s*$/.exec(was)![0]}`;

export interface Draft {
  action: Action;
  args: Record<string, unknown>;
}

/** What a draft sets on a task, from what a tool or a form was given. Links that are in `bodyNow` can stay. */
export function taskPatch(core: Core, s: Session, input: Input, bodyNow = ""): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (input.title !== undefined) out.title = own(str(input, "title", LIMITS.title));
  if (typeof input.body === "string") out.body = ownIn(input.body, bodyNow).slice(0, LIMITS.body);
  if (input.due_on !== undefined && input.due_on !== null) out.dueOn = input.due_on === "" ? null : day(input.due_on, "due_on");
  if (input.assignee_id !== undefined && input.assignee_id !== null) out.assigneeId = core.mustBeMember(s, String(input.assignee_id) || null);
  if (input.project_id !== undefined && input.project_id !== null) out.projectId = String(input.project_id) || null;
  if (input.priority !== undefined && input.priority !== null) {
    if (!Number.isInteger(input.priority) || !PRIORITIES[input.priority as number]) throw bad("priority must be 0 to 3.");
    out.priority = input.priority;
  }
  return out;
}
/** What a draft changes about an event, with times as moments. */
export function eventPatch(input: Input, tz: string): Record<string, string> {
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

/** What one tool is used with. */
export interface Using {
  core: Core;
  team: Services;
  s: Session;
  settings: AssistantSettingsRow;
  tz: string;
  /** Writes a draft down. */
  keep: (d: Draft) => Promise<void>;
  /** Told of everything given to the model, and whether it was read or only listed. */
  saw: (r: { kind: string; id: string }, read: boolean) => void;
  /** What the person typed themselves, in this conversation. Nobody else's words are ever in it. */
  typed: string;
  /** What they have selected, and where. */
  selected?: { kind: string; id: string; text: string } | undefined;
}

/** Runs one tool. Throws a TeamError or AccessDenied the model can be told about. */
export async function useTool({ core, team, s, settings, tz, keep, saw, typed, selected }: Using, name: string, given: unknown): Promise<string> {
  if (!TOOLS.some((t) => t.name === name)) throw bad("There's no such tool.");
  if (typeof given !== "object" || given === null || Array.isArray(given)) throw bad("What the tool was given couldn't be read.");
  const input = given as Input;
  const list = (key: string, most: number): string[] => {
    const v = input[key] ?? [];
    if (!Array.isArray(v) || v.length > most || v.some((x) => typeof x !== "string")) throw bad(`${key} must be a list of ${most} at most.`);
    return [...new Set(v as string[])];
  };
  const link = (kind: string, id: string, label: string) => (saw({ kind, id }, false), mentionToken({ kind, id, label }));
  const show = (r: EntityRef) => ({ kind: r.kind, id: r.id, title: r.title, ...(r.detail && r.kind !== "user" ? { detail: r.detail } : {}), link: link(r.kind, r.id, r.title) });
  /** Found as the person asking, then checked against what admins keep from the assistant. */
  async function look(kind: string, id: string): Promise<EntityRef> {
    const ref = await core.mustSee(s, { kind, id });
    if (hidden(ref, settings)) throw new TeamError("not_found", "That doesn't exist, or you can't see it.");
    return ref;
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
  async function checkProject(patch: Record<string, unknown>) {
    if (patch.projectId && !(await team.tasks.projects(s)).some((p) => p.id === patch.projectId)) throw bad("That project doesn't exist. Use list_projects.");
    return patch;
  }
  /** A note this person can change, as it's written. */
  async function noteToChange() {
    core.allow(s, "editor");
    const { id } = await look("note", str(input, "note_id", 200));
    const { note, canChange } = await team.notes.get(s, id);
    if (!canChange) throw bad("The person can read that note, but can't change it.");
    return note;
  }
  const named = () => (typeof input.variant === "string" && input.variant.trim() ? { variant: own(input.variant).slice(0, 60) } : {});
  /** The person's own notifications among these, less what's kept from the assistant. */
  async function notifications() {
    const all = await Promise.all(list("ids", 50).map((id) => team.inbox.get(s, id)));
    if (!all.length || all.some((n) => !n || n.doneAt || hidden(n.about, settings))) throw new TeamError("not_found", "One of those isn't in the person's inbox.");
    return all.map((n) => n!.id);
  }
  /** Values for a row, checked, and as they'll be shown. */
  async function rowValues(databaseId: string, rowId: string | null, also: Record<string, string> = {}) {
    const v = input.values ?? {};
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw bad("values must be an object.");
    return team.databases.readValues(s, databaseId, rowId, { ...Object.fromEntries(Object.entries(v).map(([k, x]) => [k, own(x === null ? "" : String(x))])), ...also });
  }

  switch (name) {
    case "search": {
      const found = (await core.search(s, str(input, "words", 200), 8)).filter((r) => !hidden(r, settings));
      return found.length ? JSON.stringify(found.map(show)) : "Nothing found.";
    }
    case "read": {
      const ref = await look(str(input, "kind", 50), str(input, "id", 200));
      saw(ref, true);
      const said = (await core.read(s, ref))?.text;
      if (!said) return JSON.stringify({ ...show(ref), text: "There's nothing more that can be read here." });
      return JSON.stringify({ ...show(ref), text: said.length > MOST ? `${said.slice(0, MOST)}\n[The rest was left out: it's too long.]` : said });
    }
    case "my_tasks":
      return JSON.stringify((await team.tasks.list(s, { assignee: "me" })).filter((t) => !hidden({ kind: "task", isPrivate: t.isPrivate }, settings)).slice(0, 100).map((t) => ({ kind: "task", id: t.id, title: t.title, status: t.status, priority: PRIORITIES[t.priority], due: t.dueOn, private: t.isPrivate, link: link("task", t.id, t.title) })));
    case "events": {
      const from = new Date(`${day(input.from, "from")}T00:00:00Z`);
      const to = new Date(`${day(input.to, "to")}T23:59:59Z`);
      if (to < from || to.getTime() - from.getTime() > 61 * 86_400_000) throw bad("Ask for at most 60 days, with the earlier date first.");
      const all = await team.events.between(s, from, to);
      return JSON.stringify(all.filter((e) => !hidden({ kind: "event", isPrivate: e.ownerId !== null || !!e.closed }, settings)).slice(0, 100).map((e) => ({ kind: "event", id: e.id, title: e.title, starts: e.startsAt.toISOString(), ends: e.endsAt.toISOString(), ...(e.allDay ? {} : { starts_local: localInput(e.startsAt, tz) }), all_day: e.allDay, at: e.rule ? e.at?.toISOString() : undefined, answer: e.answer ?? undefined, where: e.location || undefined, link: link("event", e.id, e.title) })));
    }
    case "find_time": {
      const minutes = input.minutes === undefined ? 30 : Number(input.minutes);
      const people = [...new Set([s.user.id, ...list("people_ids", 20)])];
      // Only when people are free. When they're taken, and by what, isn't said.
      const { free, people: who } = await team.bookings.teamTimes(s, { people, minutes, from: day(input.from, "from"), days: Number(input.days) || 1, tz });
      const unsure = who.filter((p) => p.partly).map((p) => p.name);
      return JSON.stringify({ minutes, free_starts_local: free.slice(0, 40).map((d) => localInput(d, tz)), more: free.length > 40, ...(unsure.length ? { note: `Private events of these people weren't counted, as they don't share when they're busy: ${unsure.join(", ")}.` } : {}) });
    }
    case "list_projects":
      return JSON.stringify((await team.tasks.projects(s)).slice(0, LISTED).map((p) => ({ id: p.id, name: p.name, open_tasks: p.open })));
    case "list_chats":
      return JSON.stringify((await team.chat.channels(s)).filter((c) => !hidden({ kind: "channel", isPrivate: c.type !== "public" }, settings)).slice(0, LISTED).map((c) => ({ kind: "channel", id: c.id, name: c.label, type: c.type, unread: c.unread, link: link("channel", c.id, c.type === "dm" ? c.label : `#${c.name}`) })));
    case "list_contacts": {
      const all = await team.contacts.list(s, { q: typeof input.words === "string" ? input.words : undefined });
      return JSON.stringify({ total: all.length, contacts: all.slice(0, LISTED).map((c) => ({ kind: "contact", id: c.id, name: c.name, company: c.company || undefined, stage: c.stage, follow_up_on: c.followUpOn ?? undefined, link: link("contact", c.id, c.name) })) });
    }
    case "list_notes": {
      const all = (await team.notes.list(s, typeof input.words === "string" ? input.words : undefined)).filter((n) => !hidden({ kind: "note", isPrivate: n.isPrivate }, settings));
      return JSON.stringify({ total: all.length, notes: all.slice(0, LISTED).map((n) => ({ kind: "note", id: n.id, title: n.title, private: n.isPrivate, changed: n.updatedAt.toISOString(), link: link("note", n.id, n.title) })) });
    }
    case "list_databases":
      return JSON.stringify((await team.databases.list(s)).filter((d) => !hidden({ kind: "database", isPrivate: d.isPrivate }, settings)).slice(0, LISTED).map((d) => ({ kind: "database", id: d.id, name: d.name, private: d.isPrivate, rows: d.count, link: link("database", d.id, d.name) })));
    case "database": {
      const ref = await look("database", str(input, "id", 200));
      saw(ref, true);
      const { database: d, rows, total } = await team.databases.open(s, ref.id);
      return JSON.stringify({ ...show(ref), fields: ["Name", ...d.fields.map((f) => ({ name: f.name, type: f.type, ...(f.options ? { choices: f.options.map((o) => o.name) } : {}) }))], total_rows: total, rows: rows.slice(0, 50).map((x) => ({ kind: "row", id: x.id, name: x.name, link: link("row", x.id, x.name) })) });
    }
    case "notifications":
      return JSON.stringify((await team.inbox.list(s)).filter((n) => !hidden(n.about, settings)).slice(0, LISTED).map((n) => ({ id: n.id, type: n.type, from: n.actorName ?? undefined, about: show(n.about), says: n.excerpt, at: localInput(n.createdAt, tz), unread: !n.readAt })));
    case "create_task": {
      core.allow(s, "editor");
      str(input, "title", LIMITS.title);
      const fields = await checkProject(taskPatch(core, s, input));
      if (input.private === true && fields.assigneeId && fields.assigneeId !== s.user.id) throw bad("Nobody else can have a private task. Set private to false if colleagues may see it.");
      return drafted({ action: name, args: { ...fields, ...(input.private === true ? { isPrivate: true } : {}) } });
    }
    case "update_task": {
      core.allow(s, "editor");
      const { id } = await look("task", str(input, "id", 200));
      const now = (await team.tasks.get(s, id)).task as unknown as Record<string, unknown>;
      const patch = await checkProject(taskPatch(core, s, input, String(now.body)));
      if (input.status !== undefined) {
        if (!TASK_STATUSES.includes(input.status as never)) throw bad(`status must be one of ${TASK_STATUSES.join(", ")}.`);
        patch.status = input.status;
      }
      for (const k of Object.keys(patch)) if (patch[k] === now[k]) delete patch[k];
      if (!Object.keys(patch).length) throw bad("That wouldn't change anything.");
      return drafted({ action: name, args: { id, patch, was: Object.fromEntries(Object.keys(patch).map((k) => [k, now[k]])) } });
    }
    case "create_note":
      core.allow(s, "editor");
      return drafted({ action: name, args: { title: own(str(input, "title", LIMITS.title)), text: own(str(input, "text", LIMITS.body * 5)), isPrivate: input.private !== false } });
    case "create_subtasks": {
      core.allow(s, "editor");
      const { id } = await look("task", str(input, "task_id", 200));
      const titles = list("titles", MOST_SUBTASKS).map((t) => own(t).replace(/\s+/g, " ")).filter(Boolean);
      if (!titles.length || titles.some((t) => t.length > LIMITS.title)) throw bad("Give each subtask a short title.");
      return drafted({ action: name, args: { id, titles } });
    }
    case "append_note": {
      const note = await noteToChange();
      return drafted({ action: name, args: { id: note.id, text: ownIn(str(input, "text", LIMITS.body * 5), note.text) } });
    }
    case "rewrite_note": {
      const note = await noteToChange();
      const chosen = selected?.kind === "note" && selected.id === note.id ? selected.text : undefined;
      const find = typeof input.find === "string" && input.find ? input.find : (chosen ?? note.text);
      if (!find.trim()) throw bad("That note is empty. Use append_note.");
      if (find === note.text && find.length > MOST) throw bad("That note is too long to rewrite in one go. Give find.");
      const at = note.text.indexOf(find);
      if (at < 0 || note.text.indexOf(find, at + 1) >= 0) throw bad("find has to be in the note exactly as given, and only once.");
      const words = ownIn(str(input, "text", LIMITS.body * 5), find);
      const next = spacedLike(find, words);
      if (next === find) throw bad("That wouldn't change anything.");
      return drafted({ action: name, args: { id: note.id, was: find, text: next } });
    }
    case "chat_message": {
      let place: { channelId: string; parentId?: string };
      if (typeof input.message_id === "string" && input.message_id) {
        const { id } = await look("message", input.message_id);
        const at = await team.chat.whereIs(s, id);
        // Deleted just now.
        if (!at) throw new TeamError("not_found", "That message isn't there any more.");
        place = { channelId: at.channelId, parentId: at.root };
      } else place = { channelId: (await look("channel", str(input, "channel_id", 200))).id };
      return drafted({ action: name, args: { ...place, text: own(str(input, "text", LIMITS.body)), ...named() } });
    }
    case "mail_reply": {
      core.allow(s, "editor");
      const { id } = await look("thread", str(input, "thread_id", 200));
      const { mailbox, messages } = await team.mail.thread(s, id);
      if (!mailbox.mine) throw bad(`The person can read this ${kindLabel("thread")}, but can't answer it.`);
      // Who it goes to comes from the mail itself. The model has no say in it.
      const last = messages.filter((m) => m.state === "received").at(-1);
      if (!last) throw bad("Nobody has written in this mail yet, so there's no one to reply to.");
      return drafted({ action: name, args: { threadId: id, mailboxId: mailbox.id, to: answerTo(last, mailbox.address).map((a) => a.address).join(", "), text: own(str(input, "text", LIMITS.body)), ...named() } });
    }
    case "compose_mail": {
      core.allow(s, "editor");
      const box = (await team.mail.mailboxes(s)).filter((b) => !b.signedOut).sort((a, b) => Number(b.ownerId === s.user.id) - Number(a.ownerId === s.user.id))[0];
      if (!box) throw bad("The person has no mailbox to write from.");
      const to: string[] = [];
      for (const id of list("to_ids", 20)) {
        const member = core.members(s).find((m) => m.user.id === id);
        const address = member ? member.user.email : emailsOf((await team.contacts.get(s, (await look("contact", id)).id)).contact)[0];
        if (!address) throw bad("That contact has no address.");
        to.push(address);
      }
      // An address from a mail or a note could be a trap. One the person typed is theirs.
      const theirs = addressesIn(typed);
      for (const a of list("to_addresses", 20)) {
        if (!theirs.includes(a.trim().toLowerCase())) throw bad(`The person didn't give the address ${a.slice(0, 100)}. Find who it's for among colleagues or contacts, or ask them for it.`);
        to.push(a.trim());
      }
      if (!to.length) throw bad("Give to_ids or to_addresses.");
      return drafted({ action: name, args: { mailboxId: box.id, to: [...new Set(to)].join(", "), subject: own(str(input, "subject", LIMITS.title)).replace(/\s+/g, " "), text: own(str(input, "text", LIMITS.body)) } });
    }
    case "create_row": {
      core.allow(s, "editor");
      const { id } = await look("database", str(input, "database_id", 200));
      return drafted({ action: name, args: { databaseId: id, values: (await rowValues(id, null, { Name: own(str(input, "name", 200)) })).sort((a, b) => Number(b.id === "name") - Number(a.id === "name")) } });
    }
    case "update_row": {
      core.allow(s, "editor");
      const ref = await look("row", str(input, "id", 200));
      const databaseId = await team.databases.whereIs(s, ref.id);
      const changes = (await rowValues(databaseId, ref.id)).filter((v) => !sameValue(v.value ?? undefined, v.was ?? undefined));
      if (!changes.length) throw bad("That wouldn't change anything.");
      return drafted({ action: name, args: { id: ref.id, databaseId, values: changes } });
    }
    case "snooze_notifications": {
      const until = fromLocal(str(input, "until", 40), tz);
      if (!(until.getTime() > Date.now())) throw bad("until must be a real time that's still to come, like 2026-12-31T09:30.");
      return drafted({ action: name, args: { ids: await notifications(), until: until.toISOString(), tz } });
    }
    case "archive_notifications":
      return drafted({ action: name, args: { ids: await notifications() } });
    case "create_event": {
      core.allow(s, "editor");
      const args = eventPatch(input, tz);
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
      const patch = eventPatch(input, tz);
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
