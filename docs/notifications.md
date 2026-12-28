# Notifications outside the app

The inbox is where everything arrives. People can also hear about it while the app is closed: from
their browser, by a daily email, or both. Everything is off until each person turns it on for
themselves, from the inbox under **Notifications**. The app never asks for permission by itself.

## What reaches the inbox

Each person chooses that too, on the same page, for every type of notification: in the inbox, at the
top of it, or kept out. They can also keep out everything from one part of the app, such as mail.
What's kept out isn't stored, isn't pushed and isn't in the daily email. What was already in the
inbox is only hidden, and comes back if they change their mind.

## Turning it on for a server

**In browsers.** Make a pair of keys once, and keep them: new ones turn it off for everyone.

```bash
pnpm --filter web push-keys
```

With Docker, that's `docker compose run --rm web push-keys`. Set these for the web app and the worker alike:

| Variable | |
|---|---|
| `PUSH_PUBLIC_KEY`, `PUSH_PRIVATE_KEY` | What the script printed |
| `PUSH_CONTACT` | Who the push services can write to about problems: `mailto:admin@example.org`, or an `https://` address. They're sent this |

Browsers only allow it over HTTPS, except on `localhost`. The worker has to reach the push services
over HTTPS: `fcm.googleapis.com` (Chrome and others), `*.push.services.mozilla.com`,
`*.notify.windows.com` and `*.push.apple.com`. Addresses anywhere else are refused.

**By email.** This works as soon as [the platform sends mail](platform-mail.md).

The [worker](docker.md#what-runs) sends both. With wrong settings it says what's wrong and stops; the
web app carries on without.

## What people choose

- What to hear about: mentions, things given to them, comments and replies, direct messages,
  invitations, bookings and event reminders, and new mail (off at first: it can be a lot).
- Whether it says who and what. Otherwise it only says the kind of thing: "Someone mentioned you".
- Quiet hours, on the clock of the time zone they last saved from. Nothing is sent in them. What's
  still unread afterwards comes then, as one notification. That goes for event reminders too.
- The hour for the daily email. It's only sent if something new is waiting, once a day, and has a
  link that turns it off without signing in.
- Channels, threads and single things to mute. They still show in the inbox.

## What is sent, and what isn't

- A push goes five seconds after something happens, unless it's been read by then. What's been read,
  marked done, muted, or made private since is left out, checked as that person when it's sent.
- Pushes go through the browser's maker (Google, Mozilla, Microsoft or Apple). They're encrypted
  for that browser, so the maker sees when one is sent and how long it is, not what it says.
- Signing out turns pushes off in that browser, and so does someone else signing in there. The browser
  checks that before it shows one, so it holds even if the server couldn't note it down.
- If a push service can't be reached, it's tried again for a day, only for the browsers that missed it. Browsers that no longer take them are
  forgotten.
- A push that was already handed over can still show after someone has read the thing elsewhere.
- iPhones and iPads only allow this for sites added to the home screen as an app, which this isn't
  yet. The daily email works there.
