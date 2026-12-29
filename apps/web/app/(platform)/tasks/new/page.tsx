import { kindLabel, PRIORITIES } from "@platform/team/model";
import { REMIND_BEFORE, REPEAT_FREQUENCIES, formatRepeatRule, remindLabel } from "@platform/team/tasks";
import type { Metadata } from "next";
import { ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { PeopleOptions } from "@/components/record";
import { requireSession } from "@/lib/guard";
import { auth, team } from "@/lib/platform";
import { createTask } from "../actions";

export const metadata: Metadata = { title: "New task" };

export default async function NewTask({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const session = await requireSession();
  const p = await searchParams;
  const [kind, id] = (p.from ?? "").split(":");
  const [projects, sources] = await Promise.all([team().tasks.projects(session), team().resolve(session, [...(kind && id ? [{ kind, id }] : []), ...(p.parent ? [{ kind: "task", id: p.parent }] : [])])]);
  const source = kind && id ? sources.get(`${kind}:${id}`) : undefined;
  return (
    <div className="page page--narrow">
      <h1>New task</h1>
      {source && (
        <p className="note">
          Linked to <span className="kind">{kindLabel(source.kind)}</span> {source.title}
        </p>
      )}
      <ActionForm action={createTask} className="fields">
        {source && <input type="hidden" name="from" value={`${kind}:${id}`} />}
        {p.parent && <input type="hidden" name="parent" value={p.parent} />}
        <label>
          Title
          <input name="title" required maxLength={200} defaultValue={(p.title ?? source?.title ?? "").slice(0, 200)} placeholder="e.g. Review budget tomorrow !1 #Finance every month" autoFocus autoComplete="off" />
        </label>
        <p className="under hint">
          Quick add works here too: <code>today</code>, <code>tomorrow</code>, <code>next fri</code>, <code>Jan 15</code>, <code>in 3 days</code>, <code>!1</code>–<code>!3</code>, <code>#Project</code>, <code>every weekday</code>.
        </p>
        <MentionInput name="body" label="Description" showLabel rows={6} attach="staged" placeholder="Optional. Markdown works, and @ links things." />
        <div className="fields__row">
          <label>
            Assigned to
            <select name="assignee" defaultValue="">
              <PeopleOptions members={auth().listWorkspaceMembers(session.workspaceId)} />
            </select>
          </label>
          <label>
            Priority
            <select name="priority" defaultValue="0">
              {PRIORITIES.map((x, i) => (
                <option key={x} value={i}>
                  {x}
                </option>
              ))}
            </select>
          </label>
          <label>
            Project
            <select name="project" defaultValue={p.project ?? ""}>
              <option value="">None</option>
              {projects.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Due
            <input name="due" type="date" />
          </label>
          <label>
            Time
            <input name="time" type="time" />
          </label>
          <label>
            Remind
            <select name="reminder" defaultValue="">
              <option value="">No reminder</option>
              {REMIND_BEFORE.map((b) => (
                <option key={b} value={b}>
                  {remindLabel(b)}
                </option>
              ))}
            </select>
          </label>
          <label>
            Repeat
            <select name="repeat" defaultValue="">
              <option value="">Never</option>
              {REPEAT_FREQUENCIES.map((rule) => (
                <option key={rule} value={rule}>
                  {formatRepeatRule(rule)}
                </option>
              ))}
            </select>
          </label>
        </div>
        <label className="check">
          <input type="checkbox" name="private" defaultChecked={[...sources.values()].some((x) => x.isPrivate)} /> Only I can see it
        </label>
        <p className="note">Nobody else will, admins included. You can open it to everyone later.</p>
        <button className="button--primary">Create task</button>
      </ActionForm>
    </div>
  );
}
