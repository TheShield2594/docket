# Platform

Self-hosted, privacy-first small apps. This repo is the platform monorepo; its
first module is **Docket**, a form builder where every response becomes an item
on a docket with a status, an owner and a history.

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
- `packages/platform-*`: **stand-ins** for shared platform services (`core`, `auth`,
  `billing`, `storage`, `db`). Each is an interface plus a small development
  version; the real platform replaces their insides without Docket changing.
- `apps/web`: the Next.js host. Owner screens under `/docket`, respondent forms
  under `/f/<slug>`, development sign-in at `/dev/sign-in`.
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

Then open http://localhost:3000, sign in as one of the seeded people, and see the
form at http://localhost:3000/f/household-benefits.

After changing `packages/docket/src/server/db/schema.ts`, generate a migration and commit it:

```bash
pnpm --filter @platform/docket db:generate
```

Coverage for the schema and logic modules (thresholds are enforced):

```bash
pnpm --filter @platform/docket test:coverage
```
