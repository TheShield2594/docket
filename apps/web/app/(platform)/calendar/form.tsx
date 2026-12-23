import type { Member } from "@platform/auth";
import { ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { saveEvent } from "./actions";

export function EventForm({ id, value, members, tz }: { id: string | null; value: { title: string; location: string; body: string; starts: string; ends: string; attendees: string[] }; members: Member[]; tz: string }) {
  return (
    <ActionForm action={saveEvent.bind(null, id)} className="fields">
      <label>
        Title
        <input name="title" required maxLength={200} defaultValue={value.title} autoFocus={!id} autoComplete="off" />
      </label>
      <div className="fields__row">
        <label>
          Starts
          <input name="starts" type="datetime-local" required defaultValue={value.starts} />
        </label>
        <label>
          Ends
          <input name="ends" type="datetime-local" required defaultValue={value.ends} />
        </label>
        <label>
          Place
          <input name="location" maxLength={200} defaultValue={value.location} autoComplete="off" />
        </label>
      </div>
      <p className="note">Times are in {tz.replaceAll("_", " ")}.</p>
      <fieldset>
        <legend>Who&apos;s coming</legend>
        {members.map((m) => (
          <label key={m.user.id} className="check">
            <input type="checkbox" name="attendee" value={m.user.id} defaultChecked={value.attendees.includes(m.user.id)} /> {m.user.name}
          </label>
        ))}
      </fieldset>
      <MentionInput name="body" label="Details" showLabel defaultValue={value.body} rows={4} placeholder="Agenda, links. @ links a note or task." />
      <button className="button--primary">{id ? "Save" : "Create event"}</button>
    </ActionForm>
  );
}
