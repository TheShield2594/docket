import "server-only";
import type { Session } from "@platform/auth";
import { parseQuickTask, type ParsedQuickTask } from "@platform/team/tasks";
import { dayOf } from "./dates";
import { team } from "./platform";
import { timeZone } from "./time";

/** Reads dates, priorities, projects and repeats from what someone typed as a task's title, where they are. */
export async function readQuickTask(s: Session, raw: string): Promise<ParsedQuickTask & { today: string }> {
  const [projects, tz] = await Promise.all([team().tasks.projects(s), timeZone()]);
  const today = dayOf(new Date(), tz);
  const quick = parseQuickTask(raw, { today, projects: projects.map((p) => ({ id: p.id, name: p.name })) });
  return { ...quick, title: quick.title || raw, today };
}
