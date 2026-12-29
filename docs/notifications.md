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

**In browsers.** There's nothing to do when `APP_URL` starts with `https://`. The keys are made from
`MAIL_SECRET`, the same ones each time, and the push services are given `APP_URL` as the address to
write to about problems. Changing `MAIL_SECRET` changes the keys, and then everyone has to turn
notifications on again.

To use keys of your own instead, make a pair once, and keep them. Changing from one pair to another
turns notifications off for everyone too.

```bash
pnpm --filter web push-keys
```

With Docker, that's `docker compose run --rm web push-keys`. Set these for the web app and the worker alike.
`PUSH_CONTACT` can be set without the others:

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

## On an iPhone or iPad

Apple only allows notifications for sites that are on the Home Screen, from iOS 16.4. Docket can be
put there as an app. The notifications page shows these steps on those devices, and Today mentions
it until someone says no thanks:

1. Open Docket in Safari, tap Share, then **Add to Home Screen**.
2. Open it from the Home Screen. It has its own sign-in, apart from Safari's.
3. Tap your name, then **Notifications**, and turn them on.

**Send a test** shows whether they arrive. The same page works in Android browsers and on a computer
without installing anything.

## What people choose

- What to hear about: mentions, things given to them, comments and replies, direct messages,
  invitations, bookings and event reminders, and new mail (off at first: it can be a lot).
- Whether it says who and what. Otherwise it only says the kind of thing: "Someone mentioned you".
- Quiet hours, on the clock of the time zone they last saved from. Nothing is sent in them. What's
  still unread afterwards comes then, as one notification. That goes for event reminders too.
- The hour to hear what's due today, in their browsers. It comes once a day and only if something is
  due that they have, or that they made and nobody has. It starts at 9:00 for whoever turns
  notifications on. If quiet hours or a server that's down hold it up for three hours, it's left out
  that day.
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
