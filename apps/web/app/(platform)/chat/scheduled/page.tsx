import { plainText } from "@platform/team/text";
import type { Metadata } from "next";
import { ActionButton, ActionForm } from "@/components/forms";
import { MentionInput } from "@/components/mention-input";
import { Rich } from "@/components/rich";
import { fullDate, localInput } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { cancelScheduled, changeScheduled, sendScheduledNow } from "../actions";
import { ChatFrame } from "../frame";

export const metadata: Metadata = { title: "Scheduled messages" };

export default async function Scheduled() {
  const session = await requireSession();
  const [waiting, tz] = await Promise.all([orNotFound(team().chat.scheduled(session)), timeZone()]);
  const clock = await hourClock();
  return (
    <ChatFrame session={session} current="/chat/scheduled" title="Scheduled messages">
      <p className="note">Only you see these until they&apos;re sent.</p>
      {waiting.length === 0 && <p className="empty">Nothing scheduled. Write a message, then choose “Later” beside “Send”.</p>}
      <ul className="rows">
        {waiting.map((x) => (
          <li key={x.id} className="scheduled">
            <p className="note">
              {x.problem ? <strong className="is-late">Not sent.</strong> : <time dateTime={x.sendAt.toISOString()}>{fullDate(x.sendAt, tz, clock)}</time>} To {x.where}
              {x.replyTo !== null && <>, in reply to “{plainText(x.replyTo, 60) || "a deleted message"}”</>}
            </p>
            {x.problem && <p className="form-error">{x.problem} Change the time to try again, or cancel it.</p>}
            <Rich text={x.body} base={3} />
            <div className="inline">
              <details className="edit">
                <summary>Change</summary>
                <ActionForm action={changeScheduled.bind(null, x.id)} className="fields" key={`${x.body}${x.sendAt.getTime()}`}>
                  <MentionInput name="body" label="Message" showLabel defaultValue={x.body} rows={3} required />
                  <label>
                    Send at
                    <input type="datetime-local" name="at" required defaultValue={localInput(x.sendAt, tz)} />
                  </label>
                  <button>Save</button>
                </ActionForm>
              </details>
              <ActionButton action={sendScheduledNow.bind(null, x.id)} className="quiet">
                Send now
              </ActionButton>
              <ActionButton action={cancelScheduled.bind(null, x.id)} className="quiet" confirm="Cancel this message? It won't be sent, and what you wrote is gone.">
                Cancel message
              </ActionButton>
            </div>
          </li>
        ))}
      </ul>
    </ChatFrame>
  );
}
