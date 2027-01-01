# 03: Team apps

Inbox, mail, tasks, notes, canvases, files, databases, chat, calls, calendar, contacts and an
optional assistant, in one package
(`@platform/team`) beside Docket.

## How it fits together

- **Everything can point at everything.** `@` in any text links a person, task,
  note, canvas, file, database, row, message, mail thread, contact, company, event or form response. A mention is stored
  as `@[Label](kind:id)`; a table of links gives each page its "Linked" list, in
  both directions.
- **Other modules join in** by registering an entity provider (how to find and
  search their things). Docket's responses do this in `apps/web/lib/platform.ts`.
- **Live updates** use PostgreSQL `LISTEN/NOTIFY` and server-sent events, with no
  extra service. Events carry IDs only; each page re-reads what its viewer may see.
- **Notes and canvases** are Yjs documents. Edits merge, including those made offline.
- **Text is never turned into HTML.** It's parsed to data and rendered as elements.

## Who sees what

| Thing | Who can see it |
|---|---|
| Tasks, contacts, companies, events, databases, notes, public channels | Everyone in the workspace |
| Tasks marked "Only me", with their subtasks, discussion and files | Only whoever made them. Not even an admin |
| Events marked "Only me", and events from a connected calendar until they're shared | Only their owner. Not even an admin |
| Events in a team calendar | The people in that calendar, in every view, in search and by link. An admin who isn't in it can't. One for everyone is seen by the whole workspace |
| Event templates | Only whoever saved them |
| When someone can be booked | Anyone with a booking page's address: which times are open, and nothing else |
| Whether a colleague is busy, when choosing a time | Everyone in the workspace, from events they can see anyway. Private ones count only if that person turns it on in calendar settings, and only as "busy" |
| A booking, by the link in the guest's invitation | Whoever has the link: its time, title, place and who it's with. They can move or cancel it |
| Files and folders in Shared | Everyone in the workspace |
| Files and folders in Only me | Only the person who put them there |
| Files attached to something private | Whoever can see that thing |
| Images on a canvas | Whoever can see the canvas |
| Private notes, canvases and databases | The person who made them, and whoever they share them with. Not even an admin |
| What's written in a row, and its discussion | Whoever can see its database |
| Files in a row, and their names | Whoever can see the file. One added in a private database is only its owner's, even if the database is shared |
| Something in the trash | Whoever could delete it: the person who made it and, unless it was private, admins |
| Favourites | Only the person whose they are |
| Private channels and direct messages, and what's pinned there | Their members, admins included only if added |
| Saved messages, reminders and scheduled messages | Only the person whose they are |
| A channel with guests | Its guests too, from when they were invited unless they're given all of it. Nothing else here |
| Titles and states of linked GitHub pull requests | Everyone in the workspace, whatever the repository. Never guests |
| Views, tags and fields of contacts and companies | Everyone in the workspace |
| Personal mailboxes | Their owner, and for single conversations, whoever they share them with |
| Shared mailboxes | Everyone in the workspace |
| Calls | Whoever can see the channel, direct message or event they're in |
| Questions to the assistant, follow-ups and answers | Only the person who asked |
| Saved prompts | Whoever made them, or everyone in the workspace if they chose that |

Viewers read, editors change, and admins can also delete other people's things.
Mentioning or linking something never gives access to it: links, search results and
notifications are worked out for the person looking, and anything they may not see
is left out.

**Sharing.** The owner of a private note, canvas, database or mail conversation can share it with the
people in a channel or direct message. They can read it, not change it. Who can see it
follows who is in the conversation now, so leaving it, being taken out or the owner
stopping sharing ends that at once. Each page says who can see it.

## Notes

- **Notes inside notes**, up to 10 deep. That only says where a note is shown. Who can see it is its own
  affair: a note inside one that someone can't see is at the top for them, and nothing says there's more
  above it. One started inside a private note is private too. Making a note private takes the
  same person's notes inside it along; opening it opens only that one. Someone else's note can't be moved
  into a private one.
- **Templates** are notes marked as such. A new note can start with what one says. The notes inside a
  template aren't copied, and nobody mentioned in it is told again. People are offered everyone's templates and
  their own private ones.
- **Comments** are under the note, for whoever can read it, viewers included. Whoever started the note and
  everyone in the discussion hear of new ones. Only the person who wrote a comment can change or delete it. A deleted
  one with answers leaves its place behind. Whoever started a discussion, or can change what it's about, can
  resolve it and open it again, and so does answering it. Tasks, contacts, companies and rows have the same.
- **Comments on a part of a note** stay with it. Every character in a Yjs text has an identity of its own, and the
  comment keeps those of what was selected (`note-anchor.ts`), so it's found again whatever is written
  around it. That's kept with the comment, never in the note's text. Once all of it has been deleted, the
  comment says so and shows what it was. Putting an earlier version back changes only what differs, so
  comments stay with the rest. Selected while reading, words that are in the text more than once, or have formatting in
  the middle, are quoted instead.
- **Icon and cover.** A note can have one emoji, shown wherever its title is, and a colour or a picture across the
  top. The picture is a file: whoever can't see that file sees the note without it.
- **Toggles and tables** are Markdown like the rest. A toggle is a quote that starts `> [!toggle] Title`, with
  others inside it up to four deep. Tables are GitHub's, with `\|` for a bar in a cell. In a table, Tab goes to
  the next cell and makes a new row after the last.
- **Versions.** At most every ten minutes while a note is being changed, what it said before is
  kept. A slider goes through them, showing what changed in each, how it differs from now, or
  how it looked. Any can be put back, which is itself an edit that others' work merges with, or
  copied into a new note. A copy of a private note is private.
- **Offline.** What hasn't reached the server is also kept in the browser (IndexedDB), so closing
  the page or a crash loses nothing. It's sent the next time the platform is opened here by the
  same person, in whatever app, and deleted from the browser once the server has it. Only unsent
  edits are kept, never whole notes, but they aren't encrypted: on a shared computer, go back
  online before leaving it. Edits the server still refuses after 60 days are dropped.
  Opening a page takes a connection: notes can't be opened while offline yet.
- **Databases in a note.** `/database`, or pasting the address of a database's page on an empty
  line, shows its rows there as a table or board, or as a gallery, with the view's own fields and groups. It's written
  `!@[Name](database:id){view=…}`, or with filters in the braces as they are in the address. Rows
  are read as whoever is looking and again whenever something changes, up to 100 of them. A link
  to something they may not see says so without naming it, and so does a database that's gone.
  Cells can be changed there by whoever could change them in the database, which is checked for each change.

## Getting around

- Today is the first page after signing in: today's meetings, tasks due by today, what's in the
  inbox, and undecided form responses that are the person's or nobody's. A meeting or task it already
  shows isn't repeated from the inbox. All of that is read from the other apps.
- Today also has My Day: tasks and events someone puts there themselves, in an order they choose,
  with some kept for the evening. It's stored apart from the tasks (`team_day_plans`), so planning
  one changes nothing about it, due date included, and nobody else sees it. What wasn't finished is
  offered the next day, for a month. Days turn over at midnight on the person's own clock.
- Dropping a task on Today's hours keeps time for it as an event only they see. The plan remembers
  which event that is, so dropping it again moves it. Time kept on a day gone by stays there, and a
  new event is made. On the calendar itself, dropping a task always adds one.
- At the end of a day there's a page to look back: what's finished, what to do with the rest, what
  tomorrow holds, and a note that's shown when the next day is planned.
- The window can be split in two, by keyboard or by opening something beside. The second
  half is an ordinary page in a frame from this site; other sites still can't frame it.
- The inbox can show only one kind of thing, or only what's unread, and works by keyboard.
- Mentions and the rest can reach people [while the app is closed](../notifications.md), by a push to
  their browser or a daily email. Each person turns that on for themselves.
- The menu shows the apps each person chose, under Settings, Apps in your menu. New people start with
  Today, Tasks, Calendar and Notes, and people from before that see everything until they choose. The
  choice also covers the command palette, the keyboard shortcuts, the settings list, and pull requests
  on tasks. It isn't a permission: a link to an app that's hidden still opens.
- Tasks can be made from a mail, a message or a line in a note, with a link back. One made from
  something private is private too, until its owner opens it. Ways of looking at tasks
  can be saved, and are shared by everyone.

- **Private tasks** are seen only by whoever made them, everywhere: lists, counts, search, links, live
  updates, notifications and exports. Only they can have one to do, and it can't be posted in a
  conversation. What's inside one is private as well. Making one private takes its subtasks and the
  files added there along, which isn't possible while someone else has the task or made a subtask.
  Opening it leaves its subtasks private unless asked.
- **Reminders** on a task are kept as minutes before it's due, so they move with it, and are given by the
  worker to whoever has the task by then. A due time stays on the clock of whoever set it; a day without a time counts
  from 09:00. One whose time has gone before it could be given, such as on a task made late, is dropped. "Remind me
  later" is for one person, and comes back as a new notification.
- **Sections** belong to a project. **Own order** is one order for all tasks, kept as a number on each, so moving
  one usually changes only that one, and it's the same order in every list. It's a way of sorting to choose; what was the default still is.
- **Labels** are shared by the workspace and made by using them.
- **Focus** times work on one task. Each session is kept with the task, and only the person who did it sees it.
- **Favourites** are notes, canvases, databases and their views, files and folders someone keeps in their own sidebar, up to 50.

## Trash

Deleted notes, canvases, databases, rows, files and folders go to the trash, and nothing else shows them. Everything else
is still deleted at once.

- Putting something back brings its links, discussion, sharing and place with it. Notifications about it
  don't come back.
- A note takes the notes inside it along, as far as the person may delete them, and they come back together.
  The others stay, at the top until it's back. Someone whose note was deleted along with an admin's
  finds it in their own trash.
- A row in the trash still changes with its database's fields, so it fits when it's put back. If a choice it
  used is removed, it loses it, and its history says what it was.
- After 30 days the worker deletes things for good. Browsers keep edits made offline for 60, so
  those can still be sent if a note is put back.
- Files added in a note, or in a row, stay in Files.
- What's written in a row goes with it, and comes back with it. Nobody but its owner finds a private database, or its rows, in the trash.
- A folder takes everything in it along, and brings it back. What was deleted before it stays in the trash by
  itself. If the folder something was in is gone, or is for other people now, it goes back to the top.
- A deleted file keeps its versions and still counts as storage. When it's deleted for good, its versions, what
  was read from it and its stored content go with it.

## Mail

- Connect an existing account over IMAP and SMTP, or make an internal mailbox that
  only reaches others on this platform.
- Google and Microsoft accounts connect by signing in there, once whoever runs the
  server has [registered an app](../mail-sign-in.md). Others use a password.
- Passwords and sign-in tokens are encrypted with `MAIL_SECRET` (AES-256-GCM, tied to the mailbox).
  Unencrypted connections and invalid certificates are refused.
- Messages show as their sender laid them out, or as text. The layout is cleaned, and shown in
  a frame where nothing can run. Images from elsewhere, tracking pixels included, only load
  when someone asks for them.
- Labels belong to a person, for their own mailboxes, or to the workspace, for shared ones.
  Snoozed mail leaves the inbox and comes back unread, or as soon as someone answers. Both
  stay here: the mail account doesn't get them.
- Rules deal with mail as it arrives: by sender, subject or label, they archive, label, assign, mark
  read, snooze or block. A rule for all of someone's own mailboxes is only ever used for theirs, and one
  for a shared mailbox only while whoever made it can still use it. They run in the transaction that
  stores the message, before anyone is told. They say where a message goes, so a conversation
  that's in the inbox already stays there. Mail brought in when a mailbox is first connected is left alone.
- Muting a conversation is, like archiving it, for everyone who uses its mailbox. Answers don't bring it back.
- People write notes to each other on mail in shared mailboxes. They're comments, stored apart
  from the messages, and only messages are ever read when mail is sent, quoted or given to the assistant.
  Whoever has the conversation open sees who else does, and who is writing an answer. That isn't stored.
- Searches take `from:`, `to:`, `subject:`, `has:attachment`, `before:`, `after:` and `is:unread`, next to words.
  They add conditions to the same query that checks which mailboxes the person sees. Someone can keep a
  search, and only they see it.
- A mailbox can be kept in step with its account: reading, flagging, archiving and deleting,
  both ways, and mail sent or filed elsewhere. It's off until someone turns it on. Nothing is
  ever deleted for good from here, though the provider empties its trash when it likes.
- Files are attached by choosing or dropping them, up to 25 MB in a message. Until
  the message is sent off, only the person who added a file can open it, and files never sent
  off are removed after a day. If sending fails, they stay with the message for trying again.
- Settings, limits and what's been checked for each provider are in
  [mail-providers.md](../mail-providers.md).
- Sending goes through an outbox, retried by the worker. A failure is shown on the
  message, with a way to try again.

## Files

- Files live in storage and their details in the database. Uploading a file again
  adds a version, and older ones can be opened or restored.
- What a file is comes from its contents, not its name. Only images and PDFs are
  handed to the browser to show. Everything else, HTML and SVG included, is only
  ever sent as a download, so an uploaded file can't run a script here.
- Text, Markdown, CSV and Office files (`docx`, `xlsx`, `pptx`, `odt`, `ods`, `odp`) are read by the server and
  shown as plain words and tables the page writes itself. HTML and SVG are shown as their source. Office files
  show without their layout.
- **Search** finds files by name and by what they say. The worker reads each new version, up to its first part if
  it's long. A file is only ever found by someone who can open it. What PDFs and pictures say isn't searched.
- **Starred** and **Recent** are each person's own lists. A file they can no longer see leaves both.
- Several files and folders can be moved, deleted or downloaded as one zip. Each is tried by itself, and the ones
  that couldn't be done are listed with why.
- A file attached to something is seen by the same people. If a note is made private,
  the files added in it go with it, unless they've been moved somewhere since. They
  stay private if the note is shared again. Files added in an event go with it both ways.
- Deleting is finished by the mail worker if storage fails at the time.
- Storage counts towards the workspace's allowance. Going over is said, not refused.

## Calendar

- It shows a day, three days, a week, a month, or a list of the next 30 days, and opens the way it
  was last looked at. With a mouse, drawing on the hours adds an event, dragging one moves it, and
  dragging its lower edge changes when it ends. In the month, dragging moves it to another day at
  the same time. Everything can also be done from the event's page.
- **An event in words**, such as "lunch with Sam tomorrow 1pm for 45 min" or "stand-up every weekday
  9:30", shows its title, date, time, length, people and repeat before it's added, and says what was
  assumed. Without a time it lasts all day. Without a day it's the next time the clock says that. A
  first name counts only if one person has it. Email addresses are invited as guests, which needs a
  connected mailbox.
- **Team calendars** have a name, a colour and people. An event in one can only ask people who are in
  it. Taking someone out also takes them off its events. Only whoever made an event chooses its
  calendar, and each person can hide a calendar from their own view. It can't be deleted while it
  has events still to come.
- **Categories** are words people type, and the calendar can be narrowed to one.
- **Templates** keep everything about an event but its day and guests. Duplicating opens a new event
  with everything filled in, and nothing is saved or sent until that's confirmed.
- A task dragged to a time makes an hour-long event for it that only that person sees.
- A repeating event is one event with a rule: daily, weekly on any days, monthly by date or by
  weekday, or yearly. It ends after at most 730 times or 50 years, or goes on, which is worked out
  for 10 years from its first time. After that it needs a new event. Changing or deleting can be for one time, that and later ones, or all.
- An all-day event is a day on the calendar, the same one whatever the time zone. It can't have
  guests, except in a connected calendar, which sends its own invitations, and a repeating event can't be changed to all day or back.
- People in the workspace who are asked say yes, maybe or no, to one time or to all. Someone who
  said no isn't busy then. Moving an event clears its answers.
- **Reminders** come 10 minutes before unless someone chooses otherwise, for everything or for one
  event, in the inbox and as a notification. One event can have up to five. The worker gives them,
  once each, and several that are due together come as one. If the event has a call or a link to one, the
  reminder has a "Join" button. There are none for
  all-day events, events people said no to, or cancelled bookings. What a connected calendar shows as
  free has none either, unless someone chose one for that event.
- **Finding a time** looks at two weeks, in the hours people have set for bookings or else office
  hours. It says who's busy, never with what, and who might have private events it doesn't count.
- Times are always shown where someone is. When that changes, their booking hours and reminders stay
  in the old zone until they say otherwise.
- "Every month on the 31st" skips months without one.
- Changing how an event repeats drops changes made to single times that no longer
  exist. The form says so first.
- Guests outside the platform are invited by mail, in the format other calendars
  read (iCalendar). It's sent from a connected mailbox, and answers that come back
  to it show on the event. An answer counts only if it's from the guest's address,
  as far as the mail server checks that.
- Guests are invited to every time of a repeating event, not to single ones.
- Only people who can use the mailbox can change an event with guests. An admin can
  still delete it, but then guests aren't told.

### Booking pages

People outside can book a time at `/book/<address>` without an account. Each person sets their
own hours, room before and after, and notice, and nobody can be booked until they have. A page
is with one person, with whoever of several is free (who has had the fewest lately goes first),
or with all of them at once.

- **What's busy:** events they're in, events only they can see, and everything from their
  connected calendars, as of the last sync. An all-day event takes the whole day. What Google or
  Outlook shows as free, and meetings declined there, leave the time open.
- **What the page says:** which times are open, its own title, introduction and place, and who
  it's with unless people take turns. Never what makes a time unavailable, or that anything does.
- A time is checked again when it's booked, and bookings for one person wait for each other, so
  two people can't have the same one.
- A booking is an ordinary event, so everyone in the workspace sees it, with the guest's name and
  address. It's made and sent as the page's owner, from a mail account they've connected. The
  guest gets an invitation with a calendar file, and answers it like any other. What they wrote is
  shown with the event but not mailed on, so a page can't be used to send people messages.
- One visitor can make five bookings an hour, and one address three.
- **Changing it:** the invitation has a link of the guest's own, `/book/change/<token>`, to choose
  another time or cancel, until it starts. One visitor can try ten changes an hour, and one booking
  five, whether they work or not. It can't be moved once the page is closed or deleted, only
  cancelled. A cancelled booking stays in the calendar, marked as such, and leaves the time open.
- Pages can ask up to 8 questions of their own and limit bookings in a day. People can give single
  days other hours, or none.
- Each person has a list of their bookings, and can note who didn't come.
- Bookings can be copied to one connected calendar. The copy has the guest's name but doesn't
  invite them, as they have an invitation already. It follows the booking when that's moved or
  cancelled, and changes made to the copy don't come back.

### Connected calendars

People can keep their Google or Outlook calendar in step with events here. Setting it up
is in [mail-sign-in.md](../mail-sign-in.md#calendars).

- **How:** the Google Calendar API and Microsoft Graph, because both say what changed since
  last time. CalDAV would need another way for Outlook, and a feed is one-way.
- **What:** the main calendar and any others someone adds from the account, both ways, from 30 days ago to a year ahead. The worker syncs
  about every two minutes, and sends changes made here within seconds. After a problem it
  waits longer each time, up to an hour, or as long as the provider asks.
- **Which side wins:** what each side changed is compared with what the calendar said last.
  Changes to different things are both kept. If both changed the same thing, the connected
  calendar wins. Outlook has no documented way to refuse a change based on an old version, so
  the event is read again right before sending; an edit there in that moment can be lost. An event deleted on either side is deleted on both.
- **Privacy:** events that come in are seen only by their owner, in pages, search, links and
  notifications, until the owner shares them one by one. Once shared, everyone can see them
  but only the owner can change them.
- **Each calendar** has a colour, and can be hidden here or left out of what makes its owner busy.
  Ones they can only read are left out of that at first.
- **Invitations** from other people can be answered here, and people invited to someone's own events.
  Google or Outlook sends the mail.
- **Repeating events** arrive as separate events, one for each time. Every time can be renamed, moved
  to another hour, or deleted at once. Moving them to another day has to be done there.
- **What can't be changed here:** other people's meetings, and the details of a Teams meeting,
  where changing them would lose the link to join.
- **Disconnecting** deletes the stored sign-in and the owner's private copies here. Shared
  events, and any that never reached the calendar, stay as ordinary events. Nothing
  is deleted from the calendar, but a change already on its way there may still arrive.

This was tested against stand-ins for both services, not yet against real accounts.

## Canvas

A canvas holds boxes, text, sticky notes, arrows, drawings, frames, images and cards for things from the other apps,
and several people can work on it at once. A card is looked up for whoever is looking, so it never shows
anyone something they couldn't open. A list beside the board has everything on it in
reading order, so it can be used without a mouse or without seeing it.

The drawing is our own, in SVG. What was compared:

| | Licence | Why not |
|---|---|---|
| tldraw 5 | Its own. Not open source, and production use needs a licence key | Rules it out for a self-hosted, open platform |
| Excalidraw 0.18 | MIT | About 47 MB installed, with its own data format and its own menus. Keeping that in step with Yjs, with our cards and with who may see them would be most of the work |
| y-excalidraw 2 | MIT | Joins Excalidraw to Yjs, but leaves the rest of the above |

- **How something looks is optional.** Fill, line and text colours, thickness, dashes, strength, and how an arrow runs are each
  left out until someone chooses. An item that doesn't say looks as it did before there was a choice, so older canvases haven't
  changed. Colours are kept by name, and anything else in their place is ignored.
- **A frame holds whatever has its middle in it**, and moves it along. That's worked out from where things are, so nothing has
  to be kept in step. With frames inside each other, the smallest counts.
- **Grouped** things are chosen and moved together. **Locked** ones can't be moved, changed or deleted until they're unlocked.
  **Hidden** ones aren't drawn, but are in the list and can be shown again by anyone who can edit: it's not a way to keep a secret.
- **Lining up.** Things snap to the edges and middles of others, and to a grid if that's on. Each person sets that for themselves,
  and holding Alt while dragging stops it. The arithmetic is in `canvas-geometry.ts`.
- **Images belong to the canvas**, not to Files. Each request for one checks that the person can see that canvas now, so sharing it, making it
  private or deleting it goes for its images too. They can be PNG, JPEG, GIF or WebP. One taken off the board is kept for 30 days, as that can be
  undone, and then removed by the worker. Any other file dropped on the board goes to Files, with a card.
- **Templates** are lists of ordinary items, in `canvas-templates.ts`.

It can do less than those: no export to PDF, voting, or comments on a spot.

## Chat

- **Search.** `from:`, `in:`, `before:`, `after:`, `has:file`, `has:link` and `is:thread` narrow a search
  down. What isn't one of them, or makes no sense as one, is searched for as it was typed. Channels someone
  isn't in are left out of the query itself, so `in:` a private one finds the same as `in:` one that
  doesn't exist.
- **Links to a message** (`/chat/…?at=…`) open its channel there, or its thread. They never give
  access: whoever isn't in the channel gets the same page as for one that doesn't exist.
- **Pins** are the channel's: anyone in it can add and remove them, and it says who did. **Saved** messages
  and **reminders** are each person's own. A reminder comes to the inbox once, also for someone who keeps
  chat out of it. All of them go when the message is deleted, and out of sight for whoever leaves its channel.
- **Scheduled messages** are sent by the worker, as their author, with what they may do by then. One is deleted
  in the same step that posts it, so it's sent once however many workers there are. If it
  can't be sent, it stays with its author, with the reason.
- **Forwarding** repeats the words, without mentioning people again, and links back for those who can open the
  original. Something said in private has to be confirmed first, and where it was said isn't named.
  Files that belong to that private conversation are copied to where it's forwarded, as the link would be no use there. Nobody
  gets at the originals. Viewers can't add files, so theirs aren't copied, and the page says so.
- **Reactions** can be any one emoji, up to 30 different ones on a message. The three beside a message are the ones someone
  used last, kept in their browser. The list to choose from comes from `unicode-emoji-json` and `emojilib`, is served from
  here, and is only loaded once it's opened.
- **Pictures** in messages are shown in place, up to 10 MB, read as whoever is looking. Files can be attached by pasting or
  dropping them too.
- **Unread** counts messages, replies in direct messages, and replies in threads someone hears about. Opening the channel
  clears it. What the inbox says about a thread stays until the thread is seen.
- **The line above the first new message** stays where it was when the channel opened, though by then it has all been read. A
  channel opens there if the new messages don't fit. **Mark unread** goes back to before a message, and holds until the
  channel is next opened or written in.
- **`@channel` and `@here`** (`@[channel](group:channel)`) put a mention in the inbox of everyone in the channel, or of those who are
  active. They do nothing in threads, when a message is edited, or when it's forwarded. Guests can't use them.
- **Reactions** tell whoever wrote the message, once per message, naming who reacted last. Taking one back takes that back while it's
  unread. They stay in the inbox unless someone asks for them to be pushed.
- **Active** means having the app on screen. The live connection writes the time down every 25 seconds (`team_presence`), and
  it counts for a minute. Only the last time is kept. Pages ask who is active once a minute.
- **Typing** is passed on through the live connection to the others in the conversation and never stored. It carries data, so pages
  don't reload for it, and guests aren't told. Channels with over 100 people go without.
- **Drafts** are kept in the browser, by person, until they're sent, or for a month.
- **Link previews** show a page's title and description, for up to three links in a message. This server asks for the page, once
  for the workspace and again after a month (after a day if there was nothing to show), and says nothing about who linked to it. It can't be made to reach a private network,
  also by a redirect (`@platform/core/target`, as for webhooks). Links that look secret or do something when opened, such as
  signing in or unsubscribing, are left alone, also when a page redirects to one. That goes by the address, so it can't catch them
  all: a link that does something on opening is better not shared here. No pictures are shown, though the address of one is still
  asked for. What guests write never becomes a link, so it has no previews. A message's author can hide them, and `LINK_PREVIEWS=off` stops it all.
- **Quoting** puts what someone said in the box to write in, and mentions them.
- **Channels** are renamed and archived by whoever made them, and by admins. An archived one can be read and searched, but not
  written in or edited, also by guests and scheduled messages. It keeps its name.
- **Threads** tell whoever wrote in them or follows them. Someone who stopped following hears nothing more
  until they write there again.

## Calls

Held through a [LiveKit](https://livekit.io) server the workspace runs, and not offered
without one. Why LiveKit, how to run it, and which ports and how much bandwidth it needs are in
[calls.md](../calls.md). So is who can get in, and what whoever runs a call can do.

A huddle is the same call with sound only, in a small window of its own. Someone who opens the call the usual
way is in it with them.

## The assistant

It answers questions from what's in the workspace, and drafts changes to it: tasks and subtasks,
events, notes and words in them, chat messages, mail, database rows, and snoozing or finishing
notifications. It's off until an admin turns it on and chooses one of:

- **One for everyone:** one provider, with one key or subscription that everyone shares.
- **Each person uses their own:** each person chooses from the providers an admin allows, and
  adds their own key or plan. It's used only for their questions, and nobody else, admins
  included, can see it. An admin decides which are allowed because what's looked up for a
  question goes there. What's never sent applies here too. Nobody can use an address of their
  own choosing, as the server would send to it from inside its network.

There's no mixing: with one for everyone, people's own keys aren't used, and without a key of
their own nobody falls back on someone else's.

| Provider | Paid for by |
|---|---|
| Anthropic, OpenAI, OpenRouter, OpenCode Zen, Google, Mistral, Groq, DeepSeek, xAI, Moonshot, Z.ai, Vercel AI Gateway | An API key |
| OpenCode Go | The Go subscription of the OpenCode workspace the key is from |
| Ollama Cloud, MiniMax | A subscription or pay as you go, whichever the key is for |
| ChatGPT | Each person's own ChatGPT plan. Can't be shared |
| Any server with the OpenAI chat API, including ones you run yourself | Up to you. Only as the one for everyone |

The list is `PROVIDER` in `packages/llm/src/model.ts`. The model has to be able to use tools.

- **ChatGPT plans** use OpenAI's
  [sign-in for apps people run themselves](https://developers.openai.com/siwc/token-sharing-open-source).
  Each person connects their own account on the Assistant page, and it only answers their
  questions. OpenAI sends people back to `127.0.0.1`, which this server isn't, so they paste
  the address they end up at. Tokens are encrypted with `MAIL_SECRET`. OpenAI offers this for
  open-source and locally hosted apps. It asks paid and remotely hosted ones to apply first,
  and doesn't say where a server shared by a team falls.
- **OpenCode Go** is meant for coding agents and similar traffic, which OpenCode watches for.
  Zen has no such condition.
- **Ollama's** Pro and Max plans are for one person. Its Team plan is for
  sharing. The others suit people using their own.
- **Z.ai's GLM Coding Plan can't be used**: Z.ai
  [limits it](https://docs.z.ai/devpack/faq) to tools it has approved. **Kimi Code** is
  offered for development tools, which this isn't. Both need a standard API key here.
- **Claude plans (Pro, Max) can't be used.** Anthropic
  [doesn't permit](https://code.claude.com/docs/en/legal-and-compliance) other apps to
  offer Claude sign-in or use those plans for people. Claude needs an API key.

- **Off means off.** One function talks to the provider. It reads the settings each time, so
  turning the assistant off also stops questions already being answered.
- **It sees what the person asking can see**, through the same services as the pages. Admins
  also choose whether mail, private things and Docket responses are kept from it. All
  three are until an admin says otherwise. That goes by where things are kept: words copied
  from a mail into a task are in a task.
- **It can't do anything.** Its tools only read, or write a draft. A draft shows exactly what
  would be made, changed or sent, to whom, and who would see it. Only the person who asked can approve
  it, once, and it's then done as them, if they're allowed to. It can't delete anything.
  They can change a draft first, and what they put is checked the same way. When it drafts
  several replies to choose from, approving one rejects the others. A change to a note or a row
  isn't made if what it replaces has changed since.
- **It can't send mail just anywhere.** A reply goes to whoever wrote last. A new mail can go only to
  people here, contacts, and addresses the person typed in their own question. One it read in a
  mail or a note is refused.
- **What it reads isn't trusted.** The model is told that mail and other people's words
  aren't instructions, but nothing relies on it obeying. A mail that talks it round gets, at
  worst, a draft someone has to approve or a misleading answer. Links to other sites in an answer are
  shown as text, so one can't quietly carry something out.
- **What was sent is on show** to the person who asked: every word, and where it went. It's
  saved before it's sent, and deleted with the question after 30 days.
- **What it made says so**, with who approved it and when, to everyone who can see it. That's kept.
- **It can start from what's open.** Notes, tasks, mail and chat have an Assistant menu, about
  all of it or the words selected. Whether the person can see it, and whether it's kept from the
  assistant, is checked when they ask and again when it's read. Rewriting part of a note needs
  words selected while writing, that are in it only once.
- **A follow-up takes the conversation along**, up to ten earlier questions, the newest first if
  there's too much. An earlier answer, with its drafts, is left out once anything it was
  told of, even only by title in a list or by an answer before it, can't be seen any more or is now
  kept from the assistant. If the settings or the provider have changed since, it has to be a new
  question, as what was said was meant for the old ones.
- **Answers link to what they're from**, and list everything that was read. Only things its
  tools really gave it count, and links and list are worked out each time for what the person
  can see then. What the answer says in words stays as it was.
- **Prompts** worth using again can be saved, for oneself or, by editors, for everyone. They're
  in search and commands too. Choosing one fills in the question. It isn't sent until they ask.

What goes into a question and comes out of an answer is worked out in `src/assistant-text.ts`,
which doesn't need a database or a provider.

This was tested with pretend providers, not yet with real ones.

## Databases

A database is a table with fields a team chooses. It's **separate from Docket's
forms**, and doesn't reuse their field definitions or validation:

- A form's response is written once, by someone outside, against a published version
  that never changes. A row is changed all the time, by the team, against fields that
  change too. Checks such as "required" or "at most 3" suit the first and get in the
  way of the second.
- `@platform/team` would have to depend on Docket, which should stay removable.

What's shared is what's really the same: reading and writing CSV (`@platform/core`),
including the escaping of formulas. A response can be linked from a row.

- **Fields:** text, number, date, one choice, several choices, person, checkbox, web address, email address,
  phone number, rating, length of time, a link to anything, files, rows of a database, values from linked
  rows, totals of linked rows, formulas, the row's number, and when and by whom it was added or last changed.
  Every row also has a name, which is what mentions and search show. A field can have a description.
- **Money and percentages** are numbers with a way to show them. What's stored, exported and calculated with is the
  plain number. A length of time is kept in minutes, and exported like 1h 30m.
- **A web address** is only a link if it starts with http or https, so nothing in a cell can run.
- **The row's number** is given once and never again, even if the row is deleted. "Last changed" is
  about someone changing the row, not its fields being changed for everyone. Rows from before this was kept say who
  added them until someone changes them.
- **Changing a field's type loses nothing.** Each value is turned into text and read
  back as the new type. If that doesn't give exactly the same thing, the person is
  told how many won't, and what they were is kept in a new text field beside it. If
  the values change before they agree, they're asked again.
- **Rows of a database** are fields that come in pairs, one in each database (or both in the same
  one). They show the same links from either side: linking a project to a job shows the project on the job.
  A link is kept once, in `team_row_links`, and read from both sides, so the two can't disagree. A row in the
  trash isn't shown as linked, and is again once it's back. Deleting either field deletes both, and so does deleting
  a database for good.
- **Files** in a field are uploaded to shared Files, so everyone can see them, or to Only me if the database is private. A private file added
  some other way only shows to people who may see it.
- **Totals and formulas** are worked out each time a row is read and never stored, so they can't be out of date. They
  can be filtered, sorted, exported and shown in every view, but search doesn't look through them, and importing a
  CSV file skips their columns.
- **A total** goes through the rows linked to a row: how many there are, or one of their fields added up, averaged,
  its earliest or latest date, the percent ticked, or all of it as text. It can use a formula of theirs, but not one that
  uses linked rows itself, so databases can't go round in a circle.
- **Values from linked rows** show one field of each row linked to a row. What a person sees follows what they may see
  there: a link or file they can't open says so instead of its name. A filter fits if any of the values does, and
  "isn't" if none does. Like totals, they can't show a field that uses linked rows itself. In a formula they can only be counted.
- **A formula** reads fields of its own row, by name in square brackets. It's stored with their IDs, so renaming one changes
  nothing. Kinds are checked when it's saved. If something it uses is deleted or becomes another kind, its cells say
  it can't be worked out and the field says why. The language (`formula.ts`) is our own and small: it can only read and
  calculate, has no loops, and runs no JavaScript. "Today" is the day where the person looking is. On a contact's page
  and for the assistant it's the day in UTC.
- Files, rows and whatever is worked out can't become another kind of field, or the other way round. In CSV files both are lists with
  IDs; rows can also be given by name, if only one has it.
- A choice in use can't be removed until the rows using it are changed.
- **A link shows its title only to people who may see what it points at**, in the
  table, in exports and in a row's history.
- **Templates** start a new row with a name and values. One is made from a row, without its links to other rows or its text, and
  holds a copy, so changing the row later doesn't change it. When a field changes kind, templates change with the rows, and lose nothing either.
- **Copying rows** takes their values, their text and links to other rows, not their discussion.
- **Pasting** cells from a spreadsheet goes in from the cell it's pasted in, and lines past the last row become new rows.
  Everything goes in or nothing does, with the reasons. New choices are added, as an import does. What's worked out, and rows of a
  database, are left alone. Ctrl+D takes the value from the row above, and chosen rows can be filled from the first of them.
- **Views** (a table, board, gallery, calendar or timeline, with filters and sorting) are shared by everyone, in one order for everyone.
  Filters live in the page's address until they're saved.
- **Filters** can be in groups that need all or any of what's in them, three deep. **Sorting** goes by up to five fields in
  order, with empty cells last either way. Both are worked out in one place (`table.ts`), so every layout, note and export gives the same.
- **Views, addresses and notes from before** groups and several sorts still open as they were. They're read into the new
  shape each time (`upgradeView`) and what's stored only changes when someone saves the view.
- **A calendar and a timeline** place rows by a date field, and by a second one for the day they
  end if there is one. The calendar shows a month and the timeline three. Dragging a row, or
  Shift with an arrow key, moves both dates by the same number of days. Rows without a date are counted
  below, with a link to them. In a note, these views show as a table.
- **Each view has its own fields**: which it shows and in what order, for a table, board, gallery and in notes. A table's columns
  also have a width, and its names can stay in sight. Fields added later show, unless the view says not to. A view that says nothing
  about them, as all those from before did, shows every field as the database has them. Hiding a field isn't a way
  to keep it from someone: everyone who can see the database can show it again, and exports have it.
- **Groups** put a table's rows together by a choice, several choices, person, checkbox, date (by day, week or month) or linked
  rows. A row with several is in the group of each, so the counts can add up to more than there are rows. There's always one for rows
  without a value, unless empty groups are hidden. Counts and totals are of the whole group, also when it's folded away or goes on on the
  next page. What's folded away is part of the view, up to 100 groups. A board still has its own field for columns.
- **A gallery** shows rows as cards, with a picture from a field for files or web addresses. The first PNG, JPEG, GIF or WebP file that
  loads is used, and without one there's the first letter of the name. A picture at a web address is fetched by the
  browser of whoever looks, so the site it's on learns their IP address, but not which page they're on.
- **Importing** a CSV file adds every row or none, and says which rows don't fit.
  Columns match fields by name; new ones become text fields.
- **Text in a row.** Under its fields, a row can have text of its own: the same editor as a note, with the same commands, mentions, links
  back, live editing and offline edits. A row can be opened as a page, or beside what's on the screen. Shift and a click does that in every view, and
  ¶ marks rows with something written. Search finds what's in it, and it counts as part of the row for who sees it. The export of everything has
  it as Markdown files; a CSV file doesn't. It's kept in tables of its own (`team_row_bodies`, `team_row_updates`), so rows without
  any cost nothing. Unlike a note it has no earlier versions, and a comment can quote it but isn't kept with a part of it.
- **Private databases** are seen by whoever made them, and read by the people in conversations they're shared with. Those can comment, but not
  change anything. Existing databases stay open to everyone, and only whoever made one can change that. It covers the
  whole database: there's nothing that hides single rows or fields.
  - In an open database linked to a private one, others see that there's a field for its rows, and nothing in it. Its rows
    aren't in totals, looked up values, filters, groups, exports or histories either: a history says "a row of a private database".
  - The other half of a pair is called "Linked rows" unless its owner names it, as everyone there can see that name.
  - Making a database private doesn't take back what's elsewhere already: files in shared Files, names of fields in
    other databases, copies, and what histories say.
  - The assistant leaves them out where admins exclude what's private.
- Limits: 5,000 rows, 50 fields, 200 choices and 50 views. Rows are filtered and
  sorted in the app, not by PostgreSQL, which is quick enough at that size.
- No automation.

## Contacts and companies

- **A company is a name and the domain of its email addresses.** Its people are the contacts with an
  address there, and those whose company is given by the same name. That's worked out each time, so
  there's nothing to keep up to date. Domains anyone can have an address at, such as gmail.com, are refused.
- **A contact's page shows everything with that address, and a company's everything with anyone at
  its domain**, contacts or not: mail and its attachments, files, tasks, messages, meetings and notes
  that mention them or their mail. All of it is looked up as the person reading, so mail in someone's
  own mailbox only shows to them and whoever they shared it with. Two people can see different things on one page.
- What's linked is worked out from the newest 500 conversations.
- **The timeline** puts all of that in one order, newest first, and can show one kind at a time. Something
  linked goes by when it was linked, a conversation by its last mail and a meeting by when it was. "Last
  contacted" is the last mail with them, or meeting, that the person reading can see: writing about someone doesn't count.
- **A follow-up** is a day to get in touch again. At 09:00 that day, by the clock of whoever set it, whoever looks after
  them is told once in their inbox, or whoever set it if nobody does. The worker does that.
- **Several addresses, numbers and links.** Any of a contact's addresses finds their mail and company. No address can be on two contacts.
  Web addresses can only be http or https.
- **Tags, and a team's own fields** (text, number, date, one choice, checkbox, web address), for contacts and for companies.
  A list can be filtered and sorted by any of them. What's shown is in the page's address, and can be saved as a view for everyone.
- **Bulk changes** do one contact at a time, as the person asking, and list any that couldn't be changed with why.
- **Import** reads CSV and vCard (2.1, 3 and 4). It first says what it would do. Rows without a name, or with an
  address that can't be right, are skipped and listed. Someone probably here already is never added silently: each can be left out,
  added anyway, or used to fill in what that contact doesn't have. If it's like someone else by the time it's imported, it's listed again. **Export** writes what's shown, or what's chosen. Cells that a
  spreadsheet could run as a formula are written so that they can't be. A comma or semicolon inside one of several values has a
  backslash before it, and a field called the same as one of our columns gets "(field)" after its name, so it all reads back.
- **Likely duplicates** go by addresses, numbers, names and companies, in `contact-match.ts`.
- **Merging** keeps one contact and gives it what only the other had. Where they differ, the one kept wins and the rest is noted
  under "About". Comments, history, links, rows and notifications move over, and the other's address leads to the one kept, as do
  mentions of it. It can't be undone.
- **Deals, and anything with rows of its own, are databases.** Rows with a link to a contact or company show on its
  page. "Start a database for deals" makes one with stages, a value and a date, shown as a board. From
  then on it's like any other, so a team changes its stages and fields as it likes.

## Search

- It finds any part of a word, in any language, using PostgreSQL's `pg_trgm` indexes.
  Full-text search was the alternative. It adds ranking and word forms, but only for
  languages it's told about, and it doesn't find parts of words, references or addresses.
- Who may see what is part of each query, never a filter afterwards.
- `pg_trgm` comes with PostgreSQL (the `postgresql-contrib` package on some systems, and in
  the official Docker image). Since version 13 the database's owner can add it without
  being a superuser, so the migration does. If a host doesn't allow that, an administrator
  runs `CREATE EXTENSION pg_trgm;` once first.
- One or two letters can't use an index, so those searches still read everything.
- In mail, the newest 500 matching messages are read first. If there are more, an index finds
  the few newer conversations those leave out.

The target is 200 ms at worst for three letters or more. Measured with 100,000 mails,
100,000 chat messages, 20,000 each of tasks, contacts and events, and 5,000 long notes, on
a 4-core machine (the middle of five tries, in ms):

| Searching for | Everywhere, before | after | Mail, before | after |
|---|---|---|---|---|
| a word in one mail | 793 | 17 | 739 | 10 |
| a word that isn't there | 706 | 14 | 570 | 6 |
| part of a word | 1478 | 75 | 1638 | 97 |
| a word in one mail in fifty | not measured | 70 | not measured | 103 |
| a word in a third of mails | 1534 | 69 | 1879 | 96 |
| a word in nearly every mail | 1260 | 80 | 1645 | 162 |
| two words together | 1569 | 65 | 1507 | 95 |
| two rare letters | 1333 | 660 | 1336 | 526 |
| two common letters | 1103 | 93 | 1339 | 204 |

Sending a mail to an internal mailbox went from 25 to 28 ms, and saving a new note from 5
to 7 ms. Indexes grew from 42 to 219 MB, beside 157 MB of tables. To measure again:

```bash
SEARCH_SPEED=1 pnpm --filter @platform/team exec vitest run test/search-speed.test.ts
```

## Running it

- Run the worker beside the web app (`pnpm --filter web worker`).
- A reverse proxy must not buffer `/api/live`, or updates arrive late.
- Without `PLATFORM_PEOPLE_FILE`, the worker and the app use the development sign-in, which
  has no passwords. Set it before this goes in front of anyone: see [docker.md](../docker.md#people).

## Guests in channels

An editor can invite someone from outside into one channel, for up to 90 days. They get a link
that works once; a new one replaces it. A guest isn't a member and never has a session, so nothing
that asks for one can let them in. `server/guests.ts` is all they can reach, and each query there
starts from the channel on their own row.

- They read the channel and its threads, write, reply, and delete what they wrote. They can't
  search, react, mention, link, attach, join calls, or open anything shared with the channel.
- Mentions of people show as names. Anything else mentioned shows only as what kind of thing it
  is, since its title could give something away.
- What they write is plain text here: no mentions, no clickable links, and no pull requests looked up.
- The channel says at the top who from outside can read it. Editors in it can end that at once.
- Only hashes of links and cookies are kept. The cookie is only sent to that guest's own page.

Bridges to WhatsApp and Matrix were looked at and not built: see `docs/messaging-bridges.md`.

## GitHub pull requests

Off until an admin turns it on under Tasks, GitHub. A pull request's address in a task, comment, note or
message shows its title, whether it's open, a draft, merged or closed, and its checks. A task also lists
those in its description and comments, and ones added by hand.

- Only the worker asks GitHub, for what's linked to: every minute while checks run, every three while
  it's open, daily once it's closed. Without a token that's every half hour, for public repositories only.
  When GitHub says to wait, it waits. There are no webhooks, so nothing has to be reachable from GitHub.
- If an admin chooses, a task is marked done when a pull request added to it or in its description is
  seen being merged and none of its others is still open. Ones only mentioned in comments don't count.
- The token is encrypted with `MAIL_SECRET`. Turning this off forgets it, and what was read with it.

## Not done yet

- A trash for tasks, events and contacts
- Guests at all-day events
- Statistics about bookings, tracking time, and a view of who's away
- Guests in more than one channel at once with one link, files from guests, and mail to invite them
- Pull requests on GitHub Enterprise servers, or on other sites
- Guests from outside, recording or transcripts in calls
- Copying things from one canvas to another
- Assistant questions that run by themselves, on a schedule or when something happens
- Changing how an event repeats, or which day it's on every time, in a connected calendar
- Merging two companies, and importing or exporting them
- Undoing a merge of two contacts
