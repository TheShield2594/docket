# Mail the platform sends

Some features can send mail of their own: invitations to join and links to choose a new password, receipts for form responses, links to finish a
form later, news for a form's owners, and a daily email about what's waiting in someone's inbox. It's off until whoever runs the server turns it
on, and everything works without it. This is separate from the [mailboxes](mail-providers.md)
people connect.

## Turning it on

Set these for the web app and the worker alike:

| Variable | |
|---|---|
| `PLATFORM_MAIL` | `smtp`. For development, `console` prints messages and `folder` writes them to `PLATFORM_MAIL_DIR`. `off` is the default |
| `PLATFORM_MAIL_FROM` | Who it's from: `docket@example.org`, or `Name <docket@example.org>` |
| `PLATFORM_MAIL_HOST`, `PLATFORM_MAIL_PORT` | Your mail server. Port 465 uses TLS from the start; others (587 by default) must offer STARTTLS. Nothing is sent unencrypted |
| `PLATFORM_MAIL_USER`, `PLATFORM_MAIL_PASSWORD` | If the server asks for them |
| `APP_URL` | This platform's address, for links in messages |
| `MAIL_SECRET` | Signs the links that turn mail off |

Then run the worker (`pnpm --filter web worker`). It sends everything except links to finish
later. With wrong settings the worker says what's wrong and stops, while the web app carries on
with mail off, so people can still send forms.

## What is sent

- **Receipts.** In a form's settings, choose an email question under "Email a copy to". Whoever
  answers it gets a copy of what they sent, without questions that were hidden.
- **Links to finish later.** After "Save and finish later", people can have the link emailed.
- **New responses.** On a form's page, choose who is emailed: for each response, or once a day
  after 7:00 in the form's time zone. The mail says there is one, not what it says.
- **What's waiting in someone's inbox.** Once a day, for people who [turned it on](notifications.md).
- **A webhook was turned off.** Whoever [made it](webhooks.md) is told, once.
- **Over the plan's limit.** Admins are told, once a day at most.

Mail to owners, and about the inbox, has a link that turns it off without signing in.

## What is kept

- `docket_outbox` lists what is to be sent, without the message or a respondent's address. The
  message is written from the response when it's sent, so deleting the response deletes that too.
  Finished entries are removed after 30 days.
- An address entered to get a link is used once. It's not stored or logged, and neither is the
  link. That's why it's sent straight away, and why the person is told if that fails.
- Messages load nothing when opened: no images, no tracking.

If sending fails, it's tried again eight times over about a day. A message the server
refuses outright isn't tried again. If the worker stops just after sending a message and before
noting that down, it's sent twice, with the same Message-ID.

An address gets at most five receipts and three links an hour, counted in memory by each web server.
