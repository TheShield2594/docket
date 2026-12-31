# Running it with Docker

Everything on one server of your own: the web app, its worker, PostgreSQL, and Caddy for HTTPS. You need
Docker with Compose 2.24 or later, about 2 GB of memory (building takes the most) and 5 GB of disk.

## Start

On a server, with a name that already points to it, and ports 80 and 443 open:

```bash
docker/setup.sh docket.example.org
```

Or to try it on your own computer, at http://localhost:3000:

```bash
docker/setup.sh
```

That writes `.env`, with new secrets. Then build and start everything:

```bash
docker compose up -d --build --wait
```

Nobody can sign in until you add them. This prints a password for them, once:

```bash
docker compose run --rm web people add "Ada Lovelace" ada@example.org admin
```

They can add everyone else in the app, under Settings, People.

## People

| | |
|---|---|
| `people list` | Everyone who can sign in |
| `people add "Name" email role` | The role is `admin`, `editor` or `viewer` |
| `people role email role` | Changes it |
| `people password email` | Makes a new password, and signs them out everywhere |
| `people remove email` | Ends their access. What they made stays |
| `people codes-off email` | Turns off two-step sign-in, for someone who lost their phone and recovery codes |
| `people codes-optional` | Stops requiring two-step sign-in of everyone, if an admin has turned that on |

Put `docker compose run --rm web` before each. Changes are noticed within seconds.

Once there's an admin, they can do all of this in the app instead, under Settings, People. These commands are
for adding the first one, and for when no admin can get in.

With [mail from the platform](platform-mail.md) set up, people are sent an invitation to choose their own
password, and can choose a new one from the sign-in page if they forget it. Without it, an admin is shown a
password once to pass on, and makes a new one for anyone who forgets theirs.

An admin can name the workspace and give it a logo, require two-step sign-in of everyone, and see who added,
changed or removed whom, under Settings, Workspace. All of that is kept beside the list of people, in
`people.workspace.json` and `people.log.jsonl`. Everyone can download all they can see, under Settings, Take
your data. That isn't a backup: see [Back up](#back-up).

In their settings, everyone can change their name, picture, address and password, see where they're signed in,
choose a light or dark look, a 12-hour or 24-hour clock and a time zone, and turn on two-step sign-in with an authenticator app. That app's key is kept encrypted with `SESSION_SECRET`: if that changes, everyone is signed
out, and people with two-step sign-in need a recovery code or `people codes-off`.

There's no signing in with Google or your organisation's accounts. If that's not enough for who can reach the server, put it behind a VPN, or a proxy that asks
people to sign in first. Such a proxy has to let `/f/`, `/embed/`, `/book/`, `/guest/` and `/_next/` through for forms,
booking pages and guests to work, and uploads to forms also need `/api/`. So it's a second lock, and
passwords here still matter.

## What runs

| Service | |
|---|---|
| `web` | The app. Only reachable from the server itself, on port 3000 (`PORT` in `.env` changes that) |
| `worker` | Mail, notifications, connected calendars, GitHub, calls, and [deleting what's past its time](clean-up.md). Run only one |
| `migrate` | Brings the database up to date, then stops |
| `db` | PostgreSQL. Not reachable from outside |
| `caddy` | HTTPS. Only if you gave a name |

Other settings, such as [mail about forms](platform-mail.md), [Google and Microsoft](mail-sign-in.md),
[notifications in browsers](notifications.md) and [calls](calls.md), go in `.env` too: they're listed in `.env.example`. Run `docker compose up -d` after
changing it. LiveKit, for calls, isn't included.

## A proxy of your own

Take `COMPOSE_PROFILES` out of `.env`, and send requests to `127.0.0.1:3000`. The proxy has to:

- use HTTPS: browsers don't keep the sign-in cookie without it, except on `localhost`
- put the address it was asked from in `X-Forwarded-For`, on its own or after what's there. In nginx that's
  `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`. Limits on guessing passwords and on spam go
  by the last one, as anyone can send others before it
- be the only way in: whoever can reach port 3000 themselves can say they're anyone
- keep the `Host` header, and not hold back responses from `/api/live` and `/guest/`, which stay open.
  In nginx that's `proxy_set_header Host $host;` and `proxy_buffering off;`

With more than one proxy, such as Cloudflare and then nginx, set `TRUSTED_PROXIES` in `.env` to how many there
are. The visitor is then that many from the end. Set too low, everyone counts as one visitor; too high, and people
can get round the limits.

The limits are kept in the database, so they hold for several copies of `web` together, and after a restart.
Only a code made from the address and `SPAM_SECRET` is kept, for an hour, and it can't be turned back.

## Back up

Three things, and you need all of them: the database, the files, and `.env`. Without its `MAIL_SECRET`,
saved mail passwords and tokens can't be read.

```bash
docker compose exec -T db pg_dump -U docket -Fc docket > docket.dump
```

```bash
docker compose exec -T web tar -C /data -c . > data.tar
```

To restore on a new server, put `.env` back, then, before starting the rest:

```bash
docker compose up -d --wait db
```

```bash
docker compose exec -T db pg_restore -U docket -d docket < docket.dump
```

```bash
docker compose build && docker compose run --rm -T --no-deps --entrypoint tar web -C /data -x < data.tar
```

```bash
docker compose up -d --wait
```

## Update

Back up first. Old versions mustn't run while the database is being changed, so stop them:

```bash
git pull && docker compose build && docker compose down --remove-orphans && docker compose up -d --wait
```

`docker compose down -v` deletes the database and all files. Leave out the `-v`.

## If something's wrong

`docker compose ps -a` shows what's running, and `docker compose logs web worker migrate` what they said.
`/api/health` answers `ok` while the web app reaches its database.
