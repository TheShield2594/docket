import { defineModule, type PlatformModule } from "@platform/core";

/**
 * The team apps. Each has its own manifest, so the shell treats them like any
 * other module, but they share one package: links, notifications, search and
 * live updates run across all of them.
 */
export const teamModules: PlatformModule[] = [
  defineModule({ id: "today", name: "Today", nav: [{ label: "Today", href: "/today" }], usageMetrics: [] }),
  defineModule({ id: "inbox", name: "Inbox", nav: [{ label: "Inbox", href: "/inbox" }], usageMetrics: [] }),
  defineModule({ id: "mail", name: "Mail", nav: [{ label: "Mail", href: "/mail" }], usageMetrics: [] }),
  defineModule({ id: "tasks", name: "Tasks", nav: [{ label: "Tasks", href: "/tasks" }], usageMetrics: [] }),
  defineModule({ id: "notes", name: "Notes", nav: [{ label: "Notes", href: "/notes" }], usageMetrics: [] }),
  defineModule({ id: "canvas", name: "Canvas", nav: [{ label: "Canvas", href: "/canvas" }], usageMetrics: [] }),
  defineModule({ id: "files", name: "Files", nav: [{ label: "Files", href: "/files" }], usageMetrics: ["storage_bytes"] }),
  defineModule({ id: "databases", name: "Databases", nav: [{ label: "Databases", href: "/databases" }], usageMetrics: [] }),
  defineModule({ id: "chat", name: "Chat", nav: [{ label: "Chat", href: "/chat" }], usageMetrics: [] }),
  defineModule({ id: "calendar", name: "Calendar", nav: [{ label: "Calendar", href: "/calendar" }], usageMetrics: [] }),
  defineModule({ id: "contacts", name: "Contacts", nav: [{ label: "Contacts", href: "/contacts" }], usageMetrics: [] }),
  defineModule({ id: "assistant", name: "Assistant", nav: [{ label: "Assistant", href: "/assistant" }], usageMetrics: [] }),
];
