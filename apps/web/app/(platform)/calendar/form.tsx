import type { Member } from "@platform/auth";
import { ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { saveEvent } from "./actions";
import { Series, type SeriesValue } from "./series";

interface Value {
  title: string;
  location: string;
  body: string;
  starts: string;
  ends: string;
  attendees: string[];
}
interface Props {
  id: string | null;
  /** For a repeating event, the time being looked at. */
  at?: string | null;
  value: Value;
  /** Left out for a time that was changed on its own: these belong to them all. */
  series?: SeriesValue | null;
  members: Member[];
  /** The zone the times are in. */
  tz: string;
  /** Mailboxes that can send invitations. */
  boxes: { id: string; address: string }[];
}

export function EventForm({ id, at = null, value, series = { repeat: null, guests: "", mailbox: null }, members, tz, boxes }: Props) {
  return (
    <ActionForm action={saveEvent.bind(null, id, at)} className="fields">
      <input type="hidden" name="tz" value={tz} />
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
      {series && <Series value={series} repeating={at !== null} boxes={boxes} />}
      <fieldset>
        <legend>Who&apos;s coming</legend>
        {members.map((m) => (
          <label key={m.user.id} className="check">
            <input type="checkbox" name="attendee" value={m.user.id} defaultChecked={value.attendees.includes(m.user.id)} /> {m.user.name}
          </label>
        ))}
      </fieldset>
      <MentionInput name="body" label="Details" showLabel defaultValue={value.body} rows={4} placeholder="Agenda, links. @ links a note or task." attach="shared" />
      <button className="button--primary">{id ? "Save" : "Create event"}</button>
    </ActionForm>
  );
}
