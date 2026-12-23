# 03: Team apps

Inbox, mail, tasks, notes, chat, calendar and contacts, in one package
(`@platform/team`) beside Docket. The idea of one linked workspace comes from
[Macro](https://github.com/macro-inc/macro). Macro is AGPL-3.0, so only ideas were
taken: no code, text or assets.

## How it fits together

- **Everything can point at everything.** `@` in any text links a person, task,
  note, message, mail thread, contact, event or form response. A mention is stored
  as `@[Label](kind:id)`; a table of links gives each page its "Linked" list, in
  both directions.
- **Other modules join in** by registering an entity provider (how to find and
  search their things). Docket's responses do this in `apps/web/lib/platform.ts`.
- **Live updates** use PostgreSQL `LISTEN/NOTIFY` and server-sent events, with no
  extra service. Events carry IDs only; each page re-reads what its viewer may see.
- **Notes** are Yjs documents. Edits merge, including those made offline while the
  note stays open. A version is kept at most every ten minutes.
- **Text is never turned into HTML.** It's parsed to data and rendered as elements.

## Who sees what

| Thing | Who can see it |
|---|---|
| Tasks, contacts, events, notes, public channels | Everyone in the workspace |
| Private notes | Only the person who made them |
| Private channels and direct messages | Their members, admins included only if added |
| Personal mailboxes | Only their owner |
| Shared mailboxes | Everyone in the workspace |

Viewers read, editors change, and admins can also delete other people's things.
Mentioning or linking something never gives access to it: links, search results and
notifications are worked out for the person looking, and anything they may not see
is left out.

## Mail

- Connect an existing account over IMAP and SMTP, or make an internal mailbox that
  only reaches others on this platform.
- Passwords are encrypted with `MAIL_SECRET` (AES-256-GCM, tied to the mailbox).
  Unencrypted connections and invalid certificates are refused.
- Messages are shown as text only, so remote images and tracking pixels never load.
- Reading and archiving here change nothing in the mail account.
- Sending goes through an outbox, retried by the worker. A failure is shown on the
  message, with a way to try again.

## Running it

- Run the mail worker beside the web app (`pnpm --filter web worker`).
- A reverse proxy must not buffer `/api/live`, or updates arrive late.
- The worker and the app still use the development sign-in stand-in. Real sign-in
  has to be connected before this goes in front of anyone.

## Not done yet

- Calls and video, AI agents, a canvas, databases, and a files app
- Sending attachments (received ones can be downloaded)
- Syncing with Google or Outlook calendars, repeating events and invitations by mail
- Signing in to Gmail or Outlook with OAuth. Accounts need an app password
- Email or push notifications outside the app
- Search matches text directly. It has no index, so large workspaces will need one
