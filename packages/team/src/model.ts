/** Names and limits shared by the server and the browser. No Node or database imports. */

/** Things that can be linked, mentioned and searched. Other modules add kinds through `EntityProvider`. */
export const TEAM_KINDS = ["task", "note", "canvas", "message", "channel", "thread", "contact", "company", "event", "file", "folder", "database", "view", "row", "call", "pull"] as const;
export type TeamKind = (typeof TEAM_KINDS)[number];

/** What a kind is called on screen. */
export const kindLabel = (kind: string): string => ({ thread: "mail", user: "person", pull: "pull request" })[kind] ?? kind;

/** `unknown` until GitHub has been asked, and `missing` when it says there's no such thing, or not for us. */
export type PullState = "unknown" | "missing" | "open" | "draft" | "merged" | "closed";
export type PullChecks = "none" | "pending" | "passing" | "failing";

/** Something you can point at from anywhere, as one particular person may see it. */
export interface EntityRef {
  kind: string;
  id: string;
  title: string;
  href: string;
  /** A short second line: a status, an address, a date. */
  detail?: string | undefined;
  /** Finished things are shown struck through. */
  done?: boolean | undefined;
  /** For tasks, so a line in a note can show how its task is going. */
  status?: TaskStatus | undefined;
  /** For pull requests, how it's going, once that's known. */
  pull?: { state: PullState; checks: PullChecks } | undefined;
  /** For an event held online, where to join it. */
  join?: string | undefined;
  /** Set when not everyone in the workspace can see it. */
  isPrivate?: boolean | undefined;
  /** The emoji someone gave a note. */
  icon?: string | undefined;
}

export const TASK_STATUSES = ["backlog", "todo", "doing", "done", "cancelled"] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TASK_STATUS_LABEL: Record<TaskStatus, string> = { backlog: "Backlog", todo: "To do", doing: "In progress", done: "Done", cancelled: "Cancelled" };
export const isFinished = (s: TaskStatus): boolean => s === "done" || s === "cancelled";

/** 0 is none; 3 is most urgent. */
export const PRIORITIES = ["None", "Low", "High", "Urgent"] as const;

export const CONTACT_STAGES = ["lead", "talking", "active", "past"] as const;
export type ContactStage = (typeof CONTACT_STAGES)[number];
export const CONTACT_STAGE_LABEL: Record<ContactStage, string> = { lead: "Lead", talking: "In conversation", active: "Active", past: "Past" };

/** What can be kept at hand in the sidebar. */
export const FAVOURITE_KINDS = ["note", "canvas", "database", "view", "file", "folder"] as const;
/** How long things stay in the trash. Browsers keep edits made offline for longer, so those can still be sent if it's put back. */
export const TRASH_DAYS = 30;
/** How many notes deep a note can be. */
export const NOTE_DEPTH = 10;

/** Offered first, until someone has favourites of their own. Any emoji can be a reaction. */
export const REACTIONS = ["👍", "❤️", "🎉", "👀", "✅", "😄"] as const;
/** How many different ones a message can have. */
export const MAX_REACTIONS = 30;
/** Whether a text is one emoji, with nothing else around it. */
export const isEmoji = (text: string): boolean => text.length <= 40 && (ONE_EMOJI ??= new RegExp("^\\p{RGI_Emoji}$", "v")).test(text);
/** Made when it's first needed: older browsers don't know the pattern, and only the server asks. */
let ONE_EMOJI: RegExp | undefined;

export const LIMITS = { title: 200, body: 20_000, note: 500_000, noteUpdate: 1_000_000, attachment: 25_000_000, mailAttachments: 20, file: 100_000_000 } as const;

/** Types shown on the page instead of only downloaded. Decided by a file's content, never by its name. */
export const isPreviewable = (mime: string): boolean => mime === "application/pdf" || isImage(mime);
export const isImage = (mime: string): boolean => ["image/png", "image/jpeg", "image/gif", "image/webp"].includes(mime);

/** What a live event is about. Events carry IDs only; pages re-read what they may see. */
export type LiveTopic = "tasks" | "notes" | "canvas" | "chat" | "mail" | "events" | "contacts" | "files" | "databases" | "rows" | "inbox" | "assistant" | "pulls" | "favourites" | "calls";
export interface LiveEvent {
  topic: LiveTopic;
  id?: string | undefined;
}
