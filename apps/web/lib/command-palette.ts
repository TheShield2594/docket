/** Pure search, ranking and grouping for the workspace command palette. */
import { kindLabel, type EntityRef } from "@platform/team/model";
import { APPS, isHidden } from "./menu";

export type EntityHit = EntityRef;

export type PaletteCommandKind = "go" | "create";

export interface PaletteCommand {
  id: string;
  label: string;
  href: string;
  kind: PaletteCommandKind;
  /** Leader key after `g` or `c`, for those that have one. */
  key?: string | undefined;
  keywords?: readonly string[] | undefined;
  /** Not for people who can only read. */
  editors?: boolean | undefined;
}

export interface PaletteItem {
  key: string;
  group: string;
  /** Short label shown at the left of the row. */
  kind: string;
  title: string;
  detail?: string | undefined;
  href: string;
  done?: boolean | undefined;
  shortcut?: string | undefined;
}

export interface PaletteGroup {
  label: string;
  items: PaletteItem[];
}

export const GO_TO: readonly PaletteCommand[] = [
  { id: "go-today", label: "Today", href: "/today", kind: "go", key: "h", keywords: ["home", "docket", "due", "agenda"] },
  { id: "go-inbox", label: "Inbox", href: "/inbox", kind: "go", key: "i", keywords: ["notifications", "waiting", "mentions"] },
  { id: "go-mail", label: "Mail", href: "/mail", kind: "go", key: "m", keywords: ["email", "inbox", "threads"] },
  { id: "go-calendar", label: "Calendar", href: "/calendar", kind: "go", key: "l", keywords: ["events", "schedule", "meetings"] },
  { id: "go-tasks", label: "Tasks", href: "/tasks", kind: "go", key: "t", keywords: ["todo", "projects", "board"] },
  { id: "go-notes", label: "Notes", href: "/notes", kind: "go", key: "n", keywords: ["documents", "docs", "writing"] },
  { id: "go-canvas", label: "Canvas", href: "/canvas", kind: "go", key: "w", keywords: ["whiteboard", "board", "drawing", "diagram"] },
  { id: "go-chat", label: "Chat", href: "/chat", kind: "go", key: "c", keywords: ["messages", "channels", "direct"] },
  { id: "go-contacts", label: "Contacts", href: "/contacts", kind: "go", key: "p", keywords: ["people", "crm", "companies"] },
  { id: "go-companies", label: "Companies", href: "/contacts/companies", kind: "go", key: "o", keywords: ["organisations", "crm", "accounts", "contacts"] },
  { id: "go-trash", label: "Trash", href: "/trash", kind: "go", editors: true, keywords: ["deleted", "bin", "restore", "undelete"] },
  { id: "go-docket", label: "Responses", href: "/docket/responses", kind: "go", key: "d", keywords: ["forms", "submissions"] },
  { id: "go-settings", label: "Settings", href: "/settings", kind: "go", keywords: ["account", "password", "profile", "picture", "two-step", "2fa", "sign out", "ai provider", "api key", "notifications", "github"] },
  { id: "go-look", label: "Look and time", href: "/settings/look", kind: "go", keywords: ["theme", "light", "dark", "time zone", "appearance"] },
  { id: "go-menu", label: "Apps in your menu", href: "/settings/menu", kind: "go", keywords: ["hide", "show", "more apps", "sidebar"] },
  { id: "go-export", label: "Take your data", href: "/settings/export", kind: "go", keywords: ["export", "download", "backup", "zip"] },
  { id: "go-people", label: "People who can sign in", href: "/settings/people", kind: "go", keywords: ["team", "members", "invite", "add", "users", "roles"] },
];

export const CREATE: readonly PaletteCommand[] = [
  { id: "create-task", label: "New task", href: "/tasks/new", kind: "create", key: "t", keywords: ["todo", "add", "create"] },
  { id: "create-note", label: "New note", href: "/notes?new=1", kind: "create", key: "n", keywords: ["document", "write", "create"] },
  { id: "create-canvas", label: "New canvas", href: "/canvas?new=1", kind: "create", key: "w", keywords: ["whiteboard", "drawing", "diagram", "create"] },
  { id: "create-mail", label: "New mail", href: "/mail/new", kind: "create", key: "m", keywords: ["compose", "email", "create"] },
  { id: "create-event", label: "New event", href: "/calendar/new", kind: "create", key: "e", keywords: ["meeting", "calendar", "create"] },
  { id: "create-contact", label: "New contact", href: "/contacts?new=1", kind: "create", key: "p", keywords: ["person", "company", "crm", "create"] },
];

const KIND_PLURAL: Readonly<Record<string, string>> = {
  task: "Tasks",
  note: "Notes",
  canvas: "Canvases",
  file: "Files",
  database: "Databases",
  row: "Database rows",
  thread: "Mail",
  mail: "Mail",
  message: "Messages",
  channel: "Channels",
  contact: "Contacts",
  company: "Companies",
  event: "Events",
  response: "Form responses",
  user: "People",
  person: "People",
  form: "Forms",
};

const KIND_ORDER = ["task", "note", "canvas", "thread", "mail", "message", "channel", "contact", "company", "event", "file", "database", "row", "response", "user", "person", "form"];

export function groupLabelFor(kind: string): string {
  const known = KIND_PLURAL[kind];
  if (known) return known;
  const label = kindLabel(kind);
  return label.endsWith("s") ? label[0]!.toUpperCase() + label.slice(1) : `${label[0]!.toUpperCase()}${label.slice(1)}s`;
}

function kindRank(kind: string): number {
  const index = KIND_ORDER.indexOf(kind);
  return index < 0 ? KIND_ORDER.length : index;
}

export function searchUrl(query: string): string {
  return `/api/search?q=${encodeURIComponent(query.trim())}`;
}

/**
 * Search results for the query, best display-text matches first. Results the
 * server confirmed without a title/detail match stay at the bottom, stable for ties.
 */
export function rankResults(query: string, results: readonly EntityHit[]): EntityHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const tokens = q.split(/\s+/).filter(Boolean);
  return results
    .map((result, index) => {
      const title = result.title.toLowerCase();
      const detail = (result.detail ?? "").toLowerCase();
      const haystack = `${title} ${detail}`;
      let score = 0;
      if (title === q) score = 100;
      else if (title.startsWith(q)) score = 80;
      else if (tokens.length > 1 && tokens.every((token) => title.includes(token))) score = 70;
      else if (title.includes(q)) score = 50;
      else if (tokens.every((token) => haystack.includes(token))) score = 25;
      return { result, index, score };
    })
    .sort((a, b) => b.score - a.score || kindRank(a.result.kind) - kindRank(b.result.kind) || a.index - b.index)
    .map((entry) => entry.result);
}

/** Group ranked search hits under readable headings in a stable order. */
export function groupResults(query: string, results: readonly EntityHit[]): PaletteGroup[] {
  const ranked = rankResults(query, results);
  const buckets = new Map<string, EntityHit[]>();
  for (const hit of ranked) {
    const rows = buckets.get(hit.kind) ?? [];
    rows.push(hit);
    buckets.set(hit.kind, rows);
  }
  return [...buckets.entries()]
    .sort(([a], [b]) => kindRank(a) - kindRank(b) || groupLabelFor(a).localeCompare(groupLabelFor(b)))
    .map(([kind, rows]) => {
      const label = groupLabelFor(kind);
      return {
        label,
        items: rows.map((hit) => ({
          key: `${hit.kind}:${hit.id}`,
          group: label,
          kind: kindLabel(hit.kind),
          title: hit.title,
          detail: hit.detail,
          href: hit.href,
          done: hit.done,
        })),
      };
    });
}

function commandMatches(query: string, command: PaletteCommand): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  const haystack = [command.label, command.key ?? "", command.href, ...(command.keywords ?? [])].join(" ").toLowerCase();
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

function commandItem(command: PaletteCommand, query: string, prefix: "g" | "c"): PaletteItem {
  const q = query.trim();
  const group = command.kind === "create" ? "Create" : "Go to";
  const href = command.id === "create-task" && q ? `${command.href}?title=${encodeURIComponent(q)}` : command.href;
  return {
    key: command.id,
    group,
    kind: command.kind === "create" ? "create" : "go to",
    title: command.label,
    href,
    shortcut: command.key && `${prefix} ${command.key}`,
  };
}

/** A question for the assistant that's worth asking again. */
export interface SavedPrompt {
  id: string;
  name: string;
  shared: boolean;
}
/** How many prompts are listed before anything's typed. */
const PROMPTS_SHOWN = 5;

export function promptItems(query: string, prompts: readonly SavedPrompt[]): PaletteItem[] {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matching = prompts.filter((p) => words.every((w) => `${p.name} prompt ask assistant`.toLowerCase().includes(w)));
  return (words.length ? matching : matching.slice(0, PROMPTS_SHOWN)).map((p) => ({ key: `prompt:${p.id}`, group: "Prompts", kind: "ask", title: p.name, detail: p.shared ? "for everyone" : undefined, href: `/assistant?prompt=${encodeURIComponent(p.id)}` }));
}

/** Commands and grouped search hits in the order the palette displays them. `hidden` is where the apps not in the menu are. */
export function buildPaletteGroups(query: string, results: readonly EntityHit[], canEdit = true, prompts: readonly SavedPrompt[] = [], hidden: readonly string[] = []): PaletteGroup[] {
  const q = query.trim();
  const groups: PaletteGroup[] = [];

  if (q) {
    groups.push(...groupResults(q, results));
  }

  // Something typed is more likely a prompt's name. Until then they come after the commands.
  const asks = isHidden("/assistant", hidden) ? [] : promptItems(q, prompts);
  if (q && asks.length) groups.push({ label: "Prompts", items: asks });

  const createMatches = CREATE.filter((command) => !isHidden(command.href, hidden) && commandMatches(q, command)).map((command) => commandItem(command, q, "c"));
  if (q && !isHidden("/tasks/new", hidden) && !createMatches.some((item) => item.key === "create-task")) {
    const task = CREATE.find((command) => command.id === "create-task")!;
    createMatches.push({
      ...commandItem(task, q, "c"),
      key: "create-task-query",
      title: `New task “${q}”`,
      href: `/tasks/new?title=${encodeURIComponent(q)}`,
    });
  }
  if (createMatches.length) groups.push({ label: "Create", items: createMatches });

  // Looking for an app that's hidden finds where to show it.
  const names = APPS.filter((a) => hidden.includes(a.href)).map((a) => a.name);
  const goMatches = GO_TO.map((command) => (command.id === "go-menu" ? { ...command, keywords: [...command.keywords!, ...names] } : command)).filter((command) => !isHidden(command.href, hidden) && (canEdit || !command.editors) && commandMatches(q, command)).map((command) => commandItem(command, "", "g"));
  if (goMatches.length) groups.push({ label: "Go to", items: goMatches });
  if (!q && asks.length) groups.push({ label: "Prompts", items: asks });

  return groups;
}

export function flattenGroups(groups: readonly PaletteGroup[]): PaletteItem[] {
  return groups.flatMap((group) => group.items);
}
