# Connecting mail accounts: settings and limits

What to type under **Mail → Mailboxes → Add a mailbox** for each provider, what each one
limits, and how far each has been checked.

| Provider | Incoming (IMAP) | Outgoing (SMTP) | Sign in with | Checked against the real thing |
|---|---|---|---|---|
| Self-hosted (Dovecot 2.3, Postfix) | your server, 993 (TLS) | your server, 465 (TLS) or 587 (STARTTLS) | the account's password | **Yes**: every step below |
| Gmail | `imap.gmail.com`, 993 (TLS) | `smtp.gmail.com`, 465 (TLS) | Google, or an app password | **Not yet**: needs a test account |
| Fastmail | `imap.fastmail.com`, 993 (TLS) | `smtp.fastmail.com`, 465 (TLS) | an app password | **Not yet**: needs a test account |
| Microsoft 365, Outlook.com | `outlook.office365.com`, 993 (TLS) | `smtp.office365.com`, 587 (STARTTLS) | Microsoft only | **Not yet**: needs a test account |

The limits below are what each provider publishes, read in December 2026. Those we
haven't checked against a real account may behave differently from how they're described.

## Gmail

- **Sign in with Google** if it's [set up on this server](mail-sign-in.md). Otherwise use an
  [app password](https://support.google.com/mail/answer/185833), which needs 2-Step
  Verification on the account. The usual password isn't accepted.
- Google [puts mail sent over SMTP in Sent itself](https://support.google.com/mail/answer/78892),
  so no second copy is saved from here.
- Attachments: [25 MB in a message](https://support.google.com/mail/answer/6584), the same as here.
- Workspace accounts can [send 2,000 messages a day](https://knowledge.workspace.google.com/admin/gmail/gmail-sending-limits-in-google-workspace)
  and [download 2,500 MB a day over IMAP](https://knowledge.workspace.google.com/admin/gmail/gmail-bandwidth-limits).
  Going over the second usually blocks the account for an hour.
- An account can be in [15 mail programs at once](https://support.google.com/mail/answer/7126229).
  This platform uses one connection while it checks, and one more while it sends.

## Fastmail

- Make an [app password](https://www.fastmail.com/help/articles/360058752854) with access to
  mail. The user name is the full address. The Basic plan
  [doesn't include IMAP or SMTP](https://www.fastmail.com/help/articles/1500000278342).
- [Limits](https://www.fastmail.com/help/articles/1500000277382) depend on the plan: from 4,000
  messages a day, at most half of that in an hour, and 500 sign-ins in ten minutes.
  Checking once a minute is well below that.
- Fastmail accepts messages up to 70 MB. Ones over 36 MB show here as too large, with a
  note to open them in the account.

## Microsoft 365 and Outlook.com

- [Sign in with Microsoft](mail-sign-in.md); passwords aren't supported here for these accounts.
  Sending needs Authenticated SMTP to be on for the mailbox.
- [30 messages a minute and 10,000 recipients a day](https://learn.microsoft.com/en-us/office365/servicedescriptions/exchange-online-service-description/exchange-online-limits).
  Messages over the first limit are turned away and sent again later from the outbox.
- No copy is saved to Sent from here, on the understanding that Exchange files it itself.
  **This is the first thing to confirm with a real account.**

## Your own server

- Encryption is required: TLS on 993 and 465, or STARTTLS on 143 and 587. The certificate
  has to be valid for the name you give. To trust your own certificate authority, set
  `NODE_EXTRA_CA_CERTS` to its certificate for the web app and the worker.
- The copy in Sent goes to the folder the server marks as `\Sent` or, without a mark, the
  one with a usual name. With no such folder, no copy is kept.
- Postfix refuses messages over 10 MB until `message_size_limit` is raised. For 25 MB of
  attachments it needs to be about 36 MB.

## How syncing behaves

- **First check:** mail from the last 30 days, up to the newest 5,000 messages. If it's
  interrupted, it carries on from where it stopped. Older mail stays in the account only.
- **After that:** new mail in the inbox, up to 200 messages a check, about once a minute.
  Other folders are only read for mailboxes [kept in step](#keeping-in-step-with-the-account).
- **Checking changes nothing in the account:** the inbox is opened read-only, so messages stay unread.
- **When a check fails,** the worker waits a minute, then two, then four, up to an hour, so
  it doesn't get an account locked. *Check mail* tries straight away.
- **When a provider is busy** (too many sign-ins or connections), sending is tried again
  later. A wrong password isn't.
- A message that can't be read shows as a note to open it in the account. It doesn't hold
  up the ones after it.

## Keeping in step with the account

Off for every mailbox until someone turns it on under **Mail → Mailboxes → Keep in step with
the account**. For a shared mailbox, that takes an admin. From then on:

| Here | In the account |
|---|---|
| Read a conversation, or mark it unread | All of it is marked read, or its newest message unread |
| Flag it, or remove the flag | Its newest message is flagged, or the flag comes off all of it |
| Archive it, or move it to the inbox | It moves to the archive folder, or back. In Gmail it leaves the inbox and stays in All Mail |
| Delete it, or restore it | It moves to the trash folder, or back |

| In the account | Here |
|---|---|
| Its newest message is read, or any is marked unread | The conversation is read, or unread |
| A message is flagged, or the last flag comes off | It's flagged, or not |
| Nothing of it is left in the inbox | It's archived, or in the trash if that's where all of it went |
| A message moves to the inbox | It's in the inbox |
| Mail is sent from another program | It shows in its conversation and under Sent |
| Mail is filed in the archive before it gets here | It shows under Archive |

- **Nothing is deleted for good** from here. Many providers empty their trash after about 30 days,
  though, and then it's gone from the account. It stays under Trash here.
- **Only what changes counts.** Turning it on changes nothing on either side: what differed
  before stays different until someone changes it. Turning it off drops changes still waiting.
- **When both change at once,** what was done here wins.
- **Mail moved to any other folder,** spam included, is archived here. Labels and other folders don't show.
- **Mail from Sent and the archive** is brought in from a month before the mailbox was added, 300
  messages a check. Drafts and mail already in the trash aren't. Up to the newest 10,000 messages
  in a folder are kept in step.
- **What's done here** is made in the account straight away, and tried again for about a day if that
  fails. After that Mail says so, and you can try again or leave the account as it is. What's done
  in the account shows here at the next check, about once a minute.
- Only received mail is changed in the account. Copies in Sent stay as they are.
- An account with no archive or trash folder gets one, called `Archive` or `Trash`, when it's needed.
- A mail server has to support `MOVE` or `UIDPLUS`; nearly all do. Without them, moving one message
  could erase others, so it can't be turned on.
- If a server only says part of what's in a folder, nothing is changed here because of it, and Mail says so.
- Checked against Dovecot 2.3, with `MOVE` and without. **Not yet checked** with Gmail, Fastmail or Microsoft.

## Writing and answering

- **Replies** go to the address in the sender's `Reply-To`, if there is one. Mail that arrived
  before this was added has no `Reply-To` kept, so replies to it go to the sender.
- **Bcc** addresses are never in the message itself, so the copy in the account's Sent folder
  doesn't show them. Here, everyone who works from the mailbox can see them.
- **Forwarding** sends the message's text and copies of its files, in a new conversation. The
  first 200,000 characters are quoted. A message that was too large to bring in has to be
  forwarded from the account.
- **Drafts** are kept here and aren't put in the account's Drafts folder. Only their writer sees
  them, in shared mailboxes too. Removing a mailbox removes its drafts.

## Reading and sorting

- **Layout:** mail that came as HTML can be shown as its sender laid it out. Mail that arrived
  before this was added, or whose HTML is over a million characters, shows as text only.
- **Images** that came with a message show straight away, up to 10 MB in all. Images from the web
  don't load until someone asks, each time, because they can tell the sender it was opened.
- **Labels and snoozing** stay here. Gmail's labels don't show here, and snoozed mail stays in the
  account's inbox. Snoozing archived mail puts it back there, if the mailbox is kept in step. When it comes back it's marked unread, in the account too if the mailbox
  is kept in step.

## Checking an account

This sends a few messages from a test account to itself and checks unusual encodings, that
mail stays unread, attachments, the single copy in Sent, and that a reply lands in the right
thread. It also flags, archives, deletes and restores messages of its own, and follows them doing so. It needs PostgreSQL, as the other tests do. **Use a test account:** the messages stay in it.

```bash
MAIL_CHECK_USER=you@example.org MAIL_CHECK_PASSWORD='app password' MAIL_CHECK_IMAP=imap.fastmail.com:993 MAIL_CHECK_SMTP=smtp.fastmail.com:465 pnpm --filter @platform/team exec vitest run test/account.test.ts
```

If the user name isn't the address, set `MAIL_CHECK_ADDRESS` too. Add what you find to the
table above.
