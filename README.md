# Docket

A self-hosted, privacy-first collaboration platform, for a team or one person: an inbox, mail, tasks, notes, canvases, files,
databases, chat, calls, a calendar, contacts and forms, all linked to each other. Every response to a form
becomes an item with a status, an owner and a history.

In the code, `docket` is the forms module, which came first; the product as a whole is Docket too.

To run it on your own server, see [docs/docker.md](docs/docker.md).

## Layout

- `packages/docket`: `@platform/docket`
  - `src/schema`: form definition and response schemas (Zod) and TypeScript types
  - `src/logic`: the expression language: parser, evaluator, functions, form analysis
  - `src/validate.ts`: full validation of a form definition (shape → structure → logic)
  - `src/engine`: form state shared by browser and server: visibility, required, calculated values, checks
  - `src/server`: database tables (Drizzle), form, upload and spam-protection services
  - `src/ui/renderer`: the respondent form (React), its styles and theme helpers
  - `drizzle/`: SQL migrations (generated, committed, never edited once released)
  - `fixtures/`: example forms used in tests and docs
- `packages/team`: `@platform/team`, the team apps
  - `src/server`: tables and one service per app; `core.ts` holds what they share
    (who may do what, links, mentions, notifications, search, live updates)
  - `src/server/github.ts`, `src/server/guests.ts`: how linked pull requests are going, and people from
    outside in one channel
  - `src/booking.ts`, `src/server/bookings.ts`: public pages where people outside book a time
  - `src/server/calendars`: keeping events in step with Google and Outlook calendars
  - `src/server/calls.ts`: who may join a call, for a [LiveKit server](docs/calls.md) you run
  - `src/server/assistant`: the optional AI assistant, off until an admin turns it on
  - `src/server/mail`: IMAP and SMTP, the outbox, signing in with Google and
    Microsoft, calendar invitations, and encryption of saved passwords
  - `src/text`: formatting and mentions, parsed to data and never to HTML
- `packages/llm`: `@platform/llm`, talks to the assistant's AI provider. Nothing else does
- `packages/platform-*`: shared platform services (`core`, `auth`, `billing`, `storage`, `db`, `mail`), each behind an
  interface, so that how one works can change without Docket changing.
- `apps/web`: the Next.js host. A welcome page at `/` for people who aren't signed in, what's on today at `/today`, team apps at `/inbox`, `/mail`, `/tasks` and so on,
  forms and their responses under `/docket`, respondent forms under `/f/<slug>`, signing in at `/sign-in`:
  as a seeded person in development, or with a password, and a code if they've turned that on, for people added under `/settings/people` or with `scripts/people.ts`. `scripts/worker.ts` is the worker for mail,
  connected calendars, calls and clearing up.
- `docs/design`: design proposals and decisions

## Development

Needs Node 22, pnpm 10 and PostgreSQL 16.

```bash
pnpm install
```

```bash
createdb docket && createdb docket_test
```

```bash
cp .env.example apps/web/.env.local
```

```bash
pnpm test
```

```bash
pnpm typecheck
```

The database tests connect to the server in `TEST_DATABASE_URL` (default
`postgres://docket:docket@localhost:5432/docket_test`), create a throwaway database
per test file and drop it afterwards; the user needs permission to create
databases. Without a reachable server they're skipped with a note.

GitHub runs the type check, all tests, and a production build in a browser on every pull request
(`.github/workflows/checks.yml`). There, a missing database is a failure, and files are also tested in a bucket,
on MinIO (`TEST_S3_ENDPOINT` in `.env.example`).

The checks in a browser (`apps/web/e2e`) fill in, build and work on forms as people do, and check each page for
accessibility and that filling in a form contacts nobody else. They make a database of their own too:

```bash
pnpm --filter web build && pnpm --filter web e2e
```

They need Chromium, once: `pnpm --filter web exec playwright install chromium`.

When updating a running installation, stop the old web app and worker before migrating.
Old versions don't know about newer rules, such as events only their owner may see.

To run the app with the example form:

```bash
pnpm --filter web db:migrate
```

```bash
pnpm --filter web db:seed
```

```bash
pnpm --filter web dev
```

Then open http://localhost:3000 and sign in as one of the seeded people. The form is
at http://localhost:3000/f/household-benefits.

Mail is fetched and sent by a separate process. Without it, new mail stays in the
outbox:

```bash
pnpm --filter web worker
```

Set `MAIL_SECRET` before connecting a mailbox, and keep it: saved mail passwords
can't be read without it, and neither can the assistant's API key, people's ChatGPT sign-ins or the GitHub token. To let people connect Google and Microsoft mailboxes by
signing in there, see [docs/mail-sign-in.md](docs/mail-sign-in.md). Settings and limits for each
mail provider are in [docs/mail-providers.md](docs/mail-providers.md). For receipts and other mail
about forms, see [docs/platform-mail.md](docs/platform-mail.md). What is counted about visits to a form is in [docs/insights.md](docs/insights.md). For who can do what, see [docs/roles.md](docs/roles.md), and for where files are kept, [docs/storage.md](docs/storage.md). For forms that several people fill in, see [docs/several-people.md](docs/several-people.md). To tell other systems about responses, see [docs/webhooks.md](docs/webhooks.md). For notifications while
the app is closed, see [docs/notifications.md](docs/notifications.md). To hold calls, see [docs/calls.md](docs/calls.md). How the team apps work, and what they don't do yet, is in
[docs/design/03-team-apps.md](docs/design/03-team-apps.md).

After changing `packages/docket/src/server/db/schema.ts` (or the same file in
`packages/team`), generate a migration and commit it:

```bash
pnpm --filter @platform/docket db:generate
```

Coverage for the schema and logic modules (thresholds are enforced):

```bash
pnpm --filter @platform/docket test:coverage
```
