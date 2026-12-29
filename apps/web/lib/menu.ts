/** Which apps someone has in their menu. No server imports. The others still open by link. */

export interface MenuApp {
  /** The module's, or a name of its own for a part of an app. */
  id: string;
  name: string;
  what: string;
  /** Where its pages are. */
  href: string;
}

export const APPS: readonly MenuApp[] = [
  { id: "today", name: "Today", what: "What's on and what's due, in one place", href: "/today" },
  { id: "inbox", name: "Inbox", what: "Everything that mentions you or waits for you", href: "/inbox" },
  { id: "mail", name: "Mail", what: "Your mailboxes, read and answered here", href: "/mail" },
  { id: "calendar", name: "Calendar", what: "Events, yours and shared", href: "/calendar" },
  { id: "tasks", name: "Tasks", what: "Things to do, with dates and reminders", href: "/tasks" },
  { id: "notes", name: "Notes", what: "Lists, plans and anything written down", href: "/notes" },
  { id: "canvas", name: "Canvas", what: "A whiteboard to draw and arrange things on", href: "/canvas" },
  { id: "files", name: "Files", what: "Documents and pictures, in folders", href: "/files" },
  { id: "databases", name: "Databases", what: "Tables with your own fields", href: "/databases" },
  { id: "chat", name: "Chat", what: "Messages, channels and calls", href: "/chat" },
  { id: "contacts", name: "Contacts and companies", what: "People and organisations you deal with", href: "/contacts" },
  { id: "assistant", name: "Assistant", what: "Ask about your work, and have things drafted", href: "/assistant" },
  { id: "docket", name: "Forms and responses", what: "Forms to publish, and what comes in", href: "/docket" },
  { id: "pulls", name: "GitHub pull requests", what: "Linked to tasks, for people who write software", href: "/tasks/github" },
];

/** Whether an app is in someone's menu. Until they choose, all of them are. */
export const isShown = (chosen: readonly string[] | undefined, id: string): boolean => !chosen || chosen.includes(id);

/** What to keep: nothing when it's all of them, so that apps added later show too. */
export function chosenApps(ids: readonly string[]): string[] | undefined {
  const known = APPS.filter((a) => ids.includes(a.id)).map((a) => a.id);
  return known.length === APPS.length ? undefined : known;
}

/** Where the apps that aren't in someone's menu are. */
export const hiddenHrefs = (chosen: readonly string[] | undefined): string[] => APPS.filter((a) => !isShown(chosen, a.id)).map((a) => a.href);

/** Whether a link goes to an app that's hidden. */
export function isHidden(href: string, hidden: readonly string[]): boolean {
  const path = href.split(/[?#]/)[0]!;
  // A part of an app, such as its pull requests, is chosen by itself.
  const [app] = APPS.filter((a) => path === a.href || path.startsWith(`${a.href}/`)).sort((a, b) => b.href.length - a.href.length);
  return !!app && hidden.includes(app.href);
}
