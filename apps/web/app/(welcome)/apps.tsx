"use client";

import { useState } from "react";

const APPS = [
  { id: "today", name: "Today", what: "Today’s meetings, tasks that are due, what’s waiting in your inbox and form responses nobody has taken." },
  { id: "inbox", name: "Inbox", what: "Mentions, new mail and anything handed to you, in the order it happened." },
  { id: "mail", name: "Mail", what: "The accounts you already have, over IMAP and SMTP. Several people can share a mailbox and assign what’s in it." },
  { id: "tasks", name: "Tasks", what: "As a list or a board. Tasks can show how their GitHub pull requests are going." },
  { id: "notes", name: "Notes", what: "Several people can write at once. A slider goes back through what a note used to say." },
  { id: "canvas", name: "Canvas", what: "Boxes, arrows and freehand drawing, with cards for tasks, notes and people." },
  { id: "files", name: "Files", what: "Shared folders and private ones. Upload a file again and the older version is still there to go back to." },
  { id: "databases", name: "Databases", what: "Tables with the fields you choose, from scratch or from a CSV file." },
  { id: "chat", name: "Chat", what: "Channels, threads and direct messages, with voice and video calls. You can let someone from outside into a single channel." },
  { id: "calendar", name: "Calendar", what: "Kept in step with Google or Outlook, both ways. Clients pick a free time from a booking page." },
  { id: "contacts", name: "Contacts", what: "People and companies, with the mail, files and tasks that involve them." },
  { id: "forms", name: "Forms", what: "Questions that depend on earlier answers, worked-out totals and file uploads. People can stop halfway and finish from a link." },
] as const;

/** The apps, by name. Choosing one shows its screen beside the list. */
export function Apps() {
  const [open, setOpen] = useState<(typeof APPS)[number]["id"]>("today");
  const app = APPS.find((a) => a.id === open)!;
  return (
    <section className="w-apps" aria-labelledby="apps-h">
      <div className="w-apps__list">
        <h2 id="apps-h">What’s in it</h2>
        <ul>
          {APPS.map((a) => (
            <li key={a.id}>
              <button type="button" aria-pressed={a.id === open} onClick={() => setOpen(a.id)}>
                {a.name}
              </button>
              {a.id === open && (
                <>
                  <p>{a.what}</p>
                  {/* On a phone, the screen goes under its name. */}
                  <span className="w-apps__here">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={`/welcome/${a.id}.webp`} width={1434} height={975} loading="lazy" alt={`${a.name}, as it looks in the app.`} />
                  </span>
                </>
              )}
            </li>
          ))}
        </ul>
      </div>
      <figure>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img key={app.id} src={`/welcome/${app.id}.webp`} width={1434} height={975} loading="lazy" alt={`${app.name}, as it looks in the app.`} />
      </figure>
    </section>
  );
}
