import { mentionToken } from "@platform/team/text";
import type { Metadata } from "next";
import { dayOf, localInput } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { timeZone } from "@/lib/time";
import { EventForm } from "../form";

export const metadata: Metadata = { title: "New event" };

export default async function NewEvent({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const tz = await timeZone();
  const { day, starts, ends, title = "", task: taskId } = await searchParams;
  const isTime = (x: string | undefined): x is string => x !== undefined && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x);
  // Time for a task starts as only this person's.
  const task = taskId ? (await orNotFound(team().tasks.get(session, taskId))).task : null;
  // The next full hour, on the chosen day.
  const hour = 3_600_000;
  const start = new Date(Math.ceil(Date.now() / hour) * hour);
  const [a, b] = [localInput(start, tz), localInput(new Date(start.getTime() + hour), tz)];
  const on = (v: string) => (day && /^\d{4}-\d{2}-\d{2}$/.test(day) && day !== dayOf(start, tz) ? `${day}T${v === a ? "09:00" : "10:00"}` : v);
  const [from, to] = isTime(starts) && isTime(ends) ? [starts, ends] : [on(a), on(b)];
  const [mailboxes, calendars] = await Promise.all([team().mail.mailboxes(session), team().calendars.list(session)]);
  const boxes = mailboxes.filter((b) => b.transport === "imap");
  return (
    <div className="page page--narrow">
      <h1>New event</h1>
      <EventForm id={null} tz={tz} boxes={boxes} calendars={calendars.filter((c) => !c.signedOut && !c.readOnly).map(({ id, name, address, title }) => ({ id, name: title ? `${title}, ${name}` : name, address }))} members={auth().listWorkspaceMembers(session.workspaceId)} isPrivate={task !== null} canSwitch value={{ title: task?.title ?? title.slice(0, 200), location: "", body: task ? mentionToken({ kind: "task", id: task.id, label: task.title }) : "", starts: from, ends: to, attendees: [session.user.id] }} />
    </div>
  );
}
