/** Everything someone can see in the team apps, as files other programs can open. Never what they can't, whoever they are. */
import type { Session } from "@platform/auth";
import { toCsv } from "@platform/core";
import { cleanFileName } from "@platform/storage";
import { crmViewFrom } from "../crm";
import { describeRule } from "../repeat";
import type { createChat } from "./chat";
import { TeamError } from "./core";
import type { createCompanies } from "./companies";
import type { createContacts } from "./contacts";
import type { createDatabases } from "./databases";
import type { createEvents } from "./events";
import type { createFiles } from "./files";
import type { createCanvases, createNotes } from "./notes";
import type { createTasks } from "./tasks";
import type { ZipEntry } from "./zip";

interface Apps {
  tasks: ReturnType<typeof createTasks>;
  notes: ReturnType<typeof createNotes>;
  canvases: ReturnType<typeof createCanvases>;
  databases: ReturnType<typeof createDatabases>;
  files: ReturnType<typeof createFiles>;
  contacts: ReturnType<typeof createContacts>;
  companies: ReturnType<typeof createCompanies>;
  events: ReturnType<typeof createEvents>["service"];
  chat: ReturnType<typeof createChat>["service"];
}

const bytes = (text: string) => new TextEncoder().encode(text);
const iso = (d: Date | null) => d?.toISOString() ?? "";

export function createExport(apps: Apps) {
  /** One thing after another, so little is held at once. `leftOut` hears of what couldn't be put in. */
  return async function* everything(session: Session | null, o: { tz: string; now?: Date }, leftOut: (why: string) => void): AsyncGenerator<ZipEntry> {
    const now = o.now ?? new Date();
    const taken = new Set<string>();
    /** A path nothing else in the zip has, whatever the case of its letters. */
    const path = (folder: string, name: string, ending: string) => {
      const plain = `${folder}/${cleanFileName(name.trim() || "Untitled").slice(0, 120)}`;
      let p = `${plain}${ending}`;
      for (let n = 2; taken.has(p.toLowerCase()); n++) p = `${plain} (${n})${ending}`;
      taken.add(p.toLowerCase());
      return p;
    };
    const file = (p: string, text: string, at = now): ZipEntry => ({ path: p, at, open: async () => bytes(text) });

    const tasks = await apps.tasks.everything(session);
    const refs = new Map(tasks.map((t) => [t.id, t.ref]));
    yield file("Tasks.csv", toCsv([["Task", "Title", "Status", "Priority", "Assignee", "Project", "Section", "Labels", "Due", "Part of", "Description", "Created", "Finished", "Only you"], ...tasks.map((t) => [t.ref, t.title, t.status, String(t.priority), t.assigneeName ?? "", t.projectName ?? "", t.sectionName ?? "", t.labels.map((l) => l.name).join(", "), [t.dueOn, t.dueTime].filter(Boolean).join(" "), refs.get(t.parentTaskId ?? "") ?? "", t.body, iso(t.createdAt), iso(t.finishedAt), t.isPrivate ? "yes" : ""])]));

    for (const n of await apps.notes.everything(session)) yield file(path("Notes", n.title, ".md"), n.text, n.updatedAt);
    for (const c of await apps.canvases.everything(session)) yield file(path("Canvases, only their words", c.title, ".txt"), c.text, c.updatedAt);

    for (const format of ["csv", "vcf"] as const) yield file(`Contacts.${format}`, (await apps.contacts.exportFile(session, format, crmViewFrom({}), { tz: o.tz })).text);
    const { rows: companies } = await apps.companies.browse(session, crmViewFrom({}), { tz: o.tz });
    yield file("Companies.csv", toCsv([["Name", "Domain", "Stage", "About"], ...companies.map((c) => [c.name, c.domain ?? "", c.stage, c.about])]));

    for (const d of await apps.databases.list(session)) {
      const at = path("Databases", d.name, ".csv");
      yield file(at, (await apps.databases.exportCsv(session, d.id, { tz: o.tz })).csv);
      for (const r of await apps.databases.written(session, d.id)) yield file(path(at.replace(/\.csv$/, ""), r.name, ".md"), r.text, r.updatedAt);
    }

    const events = await apps.events.everything(session);
    yield file("Calendar.csv", toCsv([["Title", "Starts", "Ends", "All day", "Repeats", "Location", "Description"], ...events.map((e) => [e.title, iso(e.startsAt), iso(e.endsAt), e.allDay ? "yes" : "", e.rule ? describeRule(e.rule, e.startsAt, e.tz ?? o.tz) : "", e.location, e.body])]));

    for (const c of await apps.chat.everything(session))
      yield { path: path(c.direct ? "Chat/Direct messages" : "Chat", c.name, ".csv"), at: now, open: async () => bytes(toCsv([["When", "Who", "Message", "Reply"], ...(await c.read()).map((m) => [iso(m.at), m.by, m.body, m.isReply ? "yes" : ""])])) };

    try {
      for (const e of (await apps.files.gather(session, "all")).entries)
        yield {
          ...e,
          path: `Files/${e.path}`,
          open: async () => {
            const body = await e.open();
            if (!body) leftOut(`Files/${e.path}: missing from storage.`);
            return body;
          },
        };
    } catch (e) {
      if (!(e instanceof TeamError)) throw e;
      leftOut("Your files: there are too many for one download. Take them from Files, a folder at a time.");
    }
  };
}
