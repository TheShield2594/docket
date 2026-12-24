# Signing in to Google and Microsoft mail and calendars

People can connect a Google or Microsoft mailbox or calendar by signing in there, so this
platform never sees the password. Each provider needs an app registered by whoever
runs the server. A provider with no details set isn't offered.

Both send people back to one address, which has to match exactly:

```
https://<your platform>/api/mail/oauth/callback
```

Set `APP_URL` to `https://<your platform>`, set the values below for **both the web
app and the mail worker**, and restart them.

## Google

1. In the [Google Cloud console](https://console.cloud.google.com/), make a project and
   set up its OAuth consent screen (Google Auth Platform).
2. Add the scope `https://mail.google.com/`. IMAP and SMTP work with
   [no narrower one](https://developers.google.com/gmail/imap/xoauth2-protocol).
3. Create an OAuth client of type **Web application** with the address above as an
   authorised redirect URI.
4. Set `MAIL_GOOGLE_CLIENT_ID` and `MAIL_GOOGLE_CLIENT_SECRET`.

**Review.**

- **Everyone is in your own Google Workspace:** set the audience to *Internal*. The
  extra requirements for restricted scopes
  [don't apply](https://support.google.com/cloud/answer/13464321).
- **Anyone else:** the app needs
  [restricted scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).
  Because mail is stored on your server, that includes a security assessment by a third
  party, repeated every 12 months. Allow several weeks, and expect the assessor to charge.
- **While an external app is in *Testing*,** only listed test users can connect, and
  Google [ends each sign-in after 7 days](https://developers.google.com/identity/protocols/oauth2#expiration).
  The mailbox will ask to be connected again every week.

## Microsoft

1. In the [Microsoft Entra admin center](https://entra.microsoft.com/), register an app.
   Its supported account types have to match `MAIL_MICROSOFT_TENANT`:

   | Who can connect | `MAIL_MICROSOFT_TENANT` |
   |---|---|
   | Only your organisation | your directory (tenant) ID |
   | Any organisation | `organizations` |
   | Any organisation, and personal accounts | `common` (the default) |
   | Personal accounts only | `consumers` |

2. Add the address above as a redirect URI of type **Web**. The *Single-page
   application* type won't do: its sign-ins
   [end after 24 hours](https://learn.microsoft.com/en-us/entra/identity-platform/refresh-tokens).
3. Add the delegated permissions
   [`IMAP.AccessAsUser.All` and `SMTP.Send`](https://learn.microsoft.com/en-us/exchange/client-developer/legacy-protocols/how-to-authenticate-an-imap-pop-smtp-application-by-using-oauth),
   and `offline_access`, `openid`, `email` and `profile`.
4. Create a client secret. Set `MAIL_MICROSOFT_CLIENT_ID` and
   `MAIL_MICROSOFT_CLIENT_SECRET`. The secret expires: note the date, because syncing
   stops when it does.

**Review and settings.**

- Many organisations only let an administrator approve an app like this. In your own,
  an administrator can approve it once for everyone.
- For other organisations, Microsoft may ask for
  [publisher verification](https://learn.microsoft.com/en-us/entra/identity-platform/publisher-verification-overview)
  before people can approve the app themselves.
- Sending needs **Authenticated SMTP** to be
  [on for the mailbox](https://learn.microsoft.com/en-us/exchange/clients-and-mobile-in-exchange-online/authenticated-client-smtp-submission).
  It's often off for the whole organisation, and security defaults turn it off.

## Calendars

Calendars use the same apps and the same client IDs and secrets as mail, but people
connect them separately, and each sign-in asks only for what it needs. They're off until
you've done this:

1. Add a second redirect URI to each app: `https://<your platform>/api/calendar/oauth/callback`.
2. **Google:** turn on the **Google Calendar API** in the project, and add the scope
   `https://www.googleapis.com/auth/calendar.events`, and
   `https://www.googleapis.com/auth/calendar.calendarlist.readonly` to list someone's other
   calendars. Check in the console whether Google wants to review your app for them.
   Calendars connected before the second one was added keep working. Their owners only need
   "Connect again" to add other calendars.
3. **Microsoft:** add the delegated Microsoft Graph permission `Calendars.ReadWrite`.
4. Set `CALENDAR_PROVIDERS` to `google`, `microsoft` or `google,microsoft`, for both the
   web app and the worker, and restart them. The worker does the syncing.

Setting a client ID also offers mail sign-in; there's no setting for calendars alone.
Leaving the mail permissions out of the app doesn't reliably stop it, as Microsoft can ask
people for permissions the app doesn't list. To stop new mailboxes from being connected,
restrict what people may consent to at the provider. For Microsoft that's a setting of each
person's own organisation, so it only covers yours: set `MAIL_MICROSOFT_TENANT` to your
directory's ID as well. A mailbox that's already connected keeps working until its access is
withdrawn there.

## What's kept

- The refresh token, and an access token that lasts about an hour, both encrypted with
  `MAIL_SECRET` and tied to one mailbox or calendar, as passwords are.
- If the provider withdraws access (someone removed it, changed their password, or left
  the mailbox unused for months), the mailbox says so and stops trying. **Connect again**
  puts it right and keeps the mail already here.
- Removing a mailbox or disconnecting a calendar deletes its tokens here. To withdraw access at the provider too,
  use your Google or Microsoft account's page of connected apps.
