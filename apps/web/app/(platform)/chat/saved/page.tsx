import type { Metadata } from "next";
import { ActionButton } from "@/components/forms";
import { fullDate } from "@/lib/dates";
import { orNotFound, requireSession } from "@/lib/guard";
import { team } from "@/lib/platform";
import { hourClock, timeZone } from "@/lib/time";
import { dropReminder, saveMessage } from "../actions";
import { ChatFrame, Found } from "../frame";

export const metadata: Metadata = { title: "Saved messages" };

export default async function Saved() {
  const session = await requireSession();
  const [{ saved, reminders }, tz] = await Promise.all([orNotFound(team().chat.saved(session)), timeZone()]);
  const clock = await hourClock();
  return (
    <ChatFrame session={session} current="/chat/saved" title="Saved messages">
      <p className="note">Only you see this list.</p>
      {saved.length === 0 && <p className="empty">Nothing saved. Choose “More”, then “Save for later” on a message.</p>}
      {saved.length > 0 && (
        <Found
          messages={saved}
          tz={tz}
          label="Saved messages"
          tools={(m) => (
            <ActionButton action={saveMessage.bind(null, m.id, false)} className="quiet">
              Remove
            </ActionButton>
          )}
        />
      )}
      {reminders.length > 0 && (
        <section className="under-list" aria-labelledby="reminders-h">
          <h2 id="reminders-h">Reminders</h2>
          <Found
            messages={reminders}
            tz={tz}
            label="Reminders"
            tools={(m) => (
              <>
                <span className="kind">{fullDate(m.remindAt!, tz, clock)}</span>
                <ActionButton action={dropReminder.bind(null, m.id)} className="quiet">
                  Remove
                </ActionButton>
              </>
            )}
          />
        </section>
      )}
    </ChatFrame>
  );
}
