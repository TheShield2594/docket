# Docket: folder structure and platform integration (proposal)

Status: **approved**: PostgreSQL + Drizzle (§4) and `/f/<slug>` respondent links (§3), decided 2026-12-12.

Docket is the platform's first module, and no shared platform code exists yet. So
this repo starts as the platform monorepo. Docket is one package in it, and the
shared auth, billing, UI, storage and database pieces are small packages behind
narrow interfaces. When the real platform services exist, they replace those
packages' internals and Docket's code doesn't change.

## 1. Layout

```
/
├─ apps/
│  └─ web/                         Next.js (App Router) host: the platform shell
│     └─ app/
│        ├─ (platform)/docket/…    owner UI: form list, builder, docket inbox
│        ├─ f/[slug]/…             respondent-facing form (see §3)
│        └─ api/docket/…           route handlers (thin: call @platform/docket/server)
├─ packages/
│  ├─ docket/                      @platform/docket: everything Docket-specific
│  │  └─ src/
│  │     ├─ schema/                Zod schemas + TS types for form definitions and responses
│  │     ├─ logic/                 expression tokenizer, parser, evaluator, static analysis
│  │     ├─ engine/                form state: visibility, required, calculated, validation
│  │     ├─ export/                CSV and JSON exporters
│  │     ├─ server/                repositories, publish/submit/resume services, spam checks
│  │     ├─ ui/                    builder, renderer, docket views (React)
│  │     └─ module.ts              module manifest (id, name, nav, routes, entitlements)
│  ├─ platform-core/               @platform/core: PlatformModule contract + module registry
│  ├─ platform-auth/               @platform/auth: session, user, workspace, roles
│  ├─ platform-billing/            @platform/billing: entitlements + usage reporting
│  ├─ platform-ui/                 @platform/ui: design tokens + accessible primitives
│  ├─ platform-db/                 @platform/db: database client + migrations runner
│  └─ platform-storage/            @platform/storage: local disk or S3-compatible
└─ docs/design/
```

`@platform/docket` has separate entry points (`/schema`, `/logic`, `/engine`,
`/server`, `/ui`), so the respondent page only ships `schema` + `logic` +
`engine` + the renderer. The builder, docket views and server code never reach
the respondent's browser.

`schema`, `logic`, `engine` and `export` are plain TypeScript with no React,
Node or database imports. That is what lets client and server run identical
logic, and what makes them quick to test.

## 2. Platform contracts

Each stand-in package exports an interface and a simple implementation.
Docket only ever imports the interface's functions.

```ts
// @platform/auth
getSession(): Promise<Session | null>            // { user: { id, email, name } }
requireWorkspaceRole(workspaceId, role): Promise<Member>   // role: "viewer" | "editor" | "admin"
listWorkspaceMembers(workspaceId): Promise<Member[]>        // assignee picker

// @platform/billing
getEntitlement(workspaceId, moduleId): Promise<{ active: boolean; limits: Record<string, number> }>
recordUsage(workspaceId, moduleId, metric, amount): Promise<{ overLimit: boolean }>

// @platform/storage
putObject(key, stream, meta) / getSignedUrl(key, ttl) / deleteObject(key)

// @platform/core
interface PlatformModule { id; name; nav; entitlements; registerRoutes? }
```

The stand-in auth is a development-only signed cookie with seeded users and a
workspace. Billing returns "active, no limits". Storage writes to a local
folder. Each is a few dozen lines, clearly marked as stand-ins.

**Billing never blocks a response.** `recordUsage` reporting `overLimit` sets
`meta.overLimit` on the response and notifies the form owner. The response is
always saved and always visible.

## 3. Routes

| Path | Who | Notes |
|---|---|---|
| `/docket` | owner | form list for the active workspace |
| `/docket/forms/[formId]/edit` | owner | two-pane builder |
| `/docket/forms/[formId]/preview` | owner | logic tester |
| `/docket/responses` | owner | the Docket inbox, every form (`?form=` narrows it to one) |
| `/docket/forms/[formId]/responses` | owner | redirects to the inbox filtered to that form |
| `/docket/responses/[responseId]` | owner | response detail, stage, decision, assignee, notes, activity |
| `/api/docket/forms/[formId]/responses` | owner | download responses: `?format=csv\|json` plus the inbox filters (editors and admins) |
| `/api/docket/files/[fileId]` | owner | download an uploaded file (workspace members only, always as an attachment) |
| `/f/[slug]` | respondent | the public form |
| `/f/[slug]/resume/[token]` | respondent | save-and-resume link |
| `/embed/[slug]` | respondent | the form for a frame on another site, if its settings allow it |
| `/api/docket/…` | both | JSON API |

**Decided (2026-12-12):** respondents use the short `/f/` prefix rather than
`/docket/`, so the product name stays out of what they see, as the brief asks.

## 4. Database (DECIDE-8, decided 2026-12-12)

There's no existing platform database to match, so this had to be chosen now.
It's the hardest decision to reverse in this project.

**Decided: PostgreSQL with Drizzle ORM.**

- **Postgres**: self-hostable everywhere, and `JSONB` stores form definitions
  and nested response data well. The docket view's filters (status, assignee,
  date, form) are ordinary indexed columns. Filtering by an answer value uses a
  JSONB expression index when needed.
- **Drizzle**: TypeScript-first, generates plain SQL migrations you can read
  and commit, and has no heavy runtime or code generation step.
- Tables use the agreed prefix: `docket_forms`, `docket_form_versions`,
  `docket_responses`, and so on.

Alternatives: **SQLite** is simpler for single-user self-hosting but weaker for
concurrent writes and JSON filtering. **MongoDB** matches the word
"collection" but adds a second database type for self-hosters to run, and
relational integrity (responses → versions → forms) suits this data.

## 5. Tooling

- pnpm workspaces, Node 22, TypeScript strict mode
- Next.js 16 (App Router), React Server Components for owner pages; the
  respondent form is server-rendered HTML with a small client island
- Zod 4 for schemas, Vitest for tests
- No CSS framework dependency in the respondent view: plain CSS using the theme
  tokens as custom properties, with system fonts or self-hosted ones

## 6. Build order (Phase 1)

Each step is a separate commit you can review.

1. **Schema package**: Zod schemas, types, and form-level validation (unique IDs,
   option values, reserved names). Tests.
2. **Logic package**: tokenizer, parser, evaluator, functions, reference
   checking, cycle detection. Tests.
3. **Engine**: given a definition and answers, compute visibility, required
   state, calculated values and validation errors. Tests. Shared by client and
   server. *Done: `evaluateForm`, `checkAnswers`, `processSubmission`.*
4. Platform stand-ins + Next.js shell + database schema and migrations
   (PostgreSQL + Drizzle, approved). *Done; notes below.*
5. Form CRUD, draft/publish with the structural diff. *Done: create, import and
   export JSON, edit the draft (as JSON until the builder in step 8), review and
   publish, close and reopen, change the link, delete (admin only, refused while
   the form has responses). Roles: viewers read, editors change, admins delete.*
6. Respondent renderer (scrolling + multi-page), spam protection, file upload.
   *Done; notes below.*
7. Submit, save and resume.
   *Done; notes below.*
8. Builder (outline + live preview, reorder, duplicate, undo/redo) and logic tester.
   *Done; notes below.*
9. Docket inbox and response detail (status, assignee, notes, activity).
   *Done; notes below.*
10. CSV/JSON export, basic theming.
   *Done; notes below. Phase 1 is complete.*

**Step 4 notes**

- Tables: `docket_forms`, `docket_form_versions`, `docket_responses`,
  `docket_response_revisions`, `docket_response_activity`, `docket_response_notes`,
  `docket_resume_tokens`, `docket_files`. Blocks and webhooks wait for phase 2.
- The database enforces the rules that protect data, not just the app: a
  response must point at a published version; partial responses have no
  stage or decision; a reason needs an outcome; published versions and the
  activity log are write-once (an UPDATE trigger refuses changes); a form with
  responses can't be deleted until its responses are (retention does that).
- Resume links store only a SHA-256 hash of the token.
- Migrations live in `packages/docket/drizzle/`, are applied per module
  (`docket_migrations` table) by `pnpm --filter web db:migrate`, and are exposed
  through their own entry point, `@platform/docket/migrations`, so the app bundle
  never includes them.
- Respondent pages (`/f/…`) are a separate root layout with no platform
  navigation or owner styles, and a Content-Security-Policy that allows nothing
  but this server, so "no third-party scripts, fonts or trackers" is enforced
  by the browser. No other site is ever sent a referrer
  (`Referrer-Policy: same-origin`, and `no-referrer` on forms and booking pages).
- No page of Docket can be shown in a frame, except `/embed/…`. Framing goes by
  address, so `/f/…` stays protected even when a form can be embedded. The code
  to paste is a plain `<iframe>`: no script of ours runs in the other site. A
  form that hasn't been allowed in its settings, and published since, links to
  its own page instead.
- Unknown, unpublished and malformed form links all give the same 404.
- The development sign-in refuses to run in production. `PLATFORM_DEV_AUTH=allow`
  overrides that for a local trial of a production build only.
- `pnpm --filter web db:seed` publishes the household-benefits example at
  `/f/household-benefits` in the seeded workspace.

**Step 6 notes**

- **Renderer** (`@platform/docket/ui/renderer`): one React component used by
  the respondent page (and later the builder preview). It runs the shared engine
  on every change, so visibility, required state and calculated values update
  as people type. One page scrolls; several pages become steps with Back and
  Continue. "Continue" checks only that step.
- **Errors**: shown after Continue or Submit, never while someone is still
  typing. A summary at the top lists each problem as "Label: message" with a
  link to the field, and takes focus; fields show the message inline, with
  `aria-invalid` and `aria-describedby`. Problems disappear as they're fixed.
  Errors the server finds are shown the same way, on their step.
- **Accessibility**: labels and fieldsets for every control, "(optional)" on
  optional questions, 44px targets, visible focus, focus moved to each new
  step's heading, `autocomplete` tokens for personal details (new optional
  field property, WCAG 1.3.5), plain-text content blocks (no HTML is ever
  interpreted). axe-core finds no WCAG 2.2 AA violations on the example form.
- **Uploads** go to `/api/f/<slug>/files` as soon as a file is chosen. The
  server checks the field, size (the form's limit, 10 MB by default, 25 MB at
  most), type, and that PDFs and common images really are what they claim by
  their first bytes. Files are stored unattached and removed after a day unless
  a submitted response refers to them (step 7).
- **Spam** (no third party, nothing kept about people): a hidden honeypot
  field; a signed "form shown at" stamp, so instant or forged submissions are
  dropped; a per-form, per-visitor hourly limit keyed by an HMAC of the IP
  address (the address itself isn't stored); and, when the form's `captcha`
  setting is `altcha`, a proof-of-work challenge the browser solves in the
  background in about a second, with no puzzle for the person. Bots caught by
  the honeypot or the stamp get the normal confirmation and nothing is saved;
  people who might be caught (rate limit, expired page) get a message saying
  what to do. Limits are in memory, which suits a single self-hosted server.
- Blank answers are no longer stored (unanswered means absent, DECIDE-6).

Steps 1–3 don't depend on the database or the platform, so they can proceed
while §4 is decided.

**Step 7 notes**

- **Submit** (`createResponseService().submit`): spam screening first (in the
  route, since it needs the visitor's address), then the shared engine. What's
  saved is the engine's result: hidden answers dropped, calculated values
  worked out on the server. The response starts at the form's first stage, gets
  a respondent participant and a `submitted` history entry.
- **Plan limits never block**: usage is recorded after the response is safely
  stored. Past a limit the response is still saved and visible, flagged
  `overLimit`, with an `over_limit` history entry for the owner (shown in the
  inbox, step 9).
- **Files**: each file answer must be an upload for this form and this
  question, not attached to another response. The stored name, size and type
  are used, not the browser's. Uploads no longer in the answers are detached,
  so the daily clean-up removes them.
- **Reference**: the confirmation shows a short reference (`7F3K-9Q2M`), the
  end of the response ID, so the inbox can find it.
- **Copy of the answers**: when `settings.receipt.enabled`, the confirmation
  lists the answers as people read them (option labels, file names, formatted
  dates and amounts) with "Print or save as PDF". It can be
  emailed too, if the platform [sends mail](../platform-mail.md).
- **Save and finish later** (on unless the form turns it off): stores an
  unfinished (`partial`) response and shows a private link
  `/f/<slug>/resume/<token>` once, with a copy button and the date it stops
  working (`expiresDays`, 30 by default, extended on each save). The token is
  32 random bytes; only its SHA-256 hash is stored. Saving again updates the
  same attempt. Submitting from a resumed link submits that attempt, against
  the latest published version, and the link stops working. Resume pages are
  `no-store` and `noindex`; links work in any browser, with no account.
- **Clean-up**: `pnpm --filter web db:cleanup` (run hourly from cron or a
  timer) removes expired links, unfinished responses left with no link, and
  uploads never attached to a response.

**Step 8 notes**

- **Builder** (`@platform/docket/ui/builder`) replaces the temporary JSON
  editor. Two panes: on the left an outline (pages → sections → questions,
  with problem counts) and a property editor for whatever is selected; on the
  right the real respondent renderer as a live preview, and the logic tester.
  Settings, Theme and JSON are tabs beside Questions.
- **Edits are pure functions** (`ui/builder/ops.ts`) that return a new
  definition, so undo/redo keeps whole copies (100 steps; typing in one box is
  one step). Ctrl/Cmd+Z, Shift+Z and S work; text boxes keep their own undo.
- **Reordering**: drag in the outline, or Move up / Move down (which crosses
  into the next section), so it works without a mouse.
- **IDs**: new questions get unique IDs; an ID can be renamed until a
  published version uses it, then it's locked (`publishedFieldIds`).
- **Problems** from validation are shown on the property they're about, counted
  in the outline, and summarised in the toolbar. While the draft has errors the
  preview keeps showing the last version without any.
- **Logic tester**: fill in the preview and see, for every question, whether
  it's shown and required and its value, logic problems, and what would be
  refused on submit. "Pretend today is" tests date rules. Nothing is sent: the
  preview's submit, save and uploads stay in the browser.
- **Saving** sends the whole draft with the `draftUpdatedAt` it was loaded
  with, so someone else's newer save is never overwritten silently. Leaving
  with unsaved changes asks first.
- Reusable blocks wait for phase 2 (see the issues).

**Step 9 notes**

- `createInboxService({ db, auth })` in `src/server/inbox.ts`. Viewers read,
  editors work on responses, admins delete. Every query is scoped to the
  session's workspace; another workspace's response reads as "not found".
- Groups: **Open** (not closed), each **stage** (at that stage, no decision,
  not closed), **Decided** (decision recorded, not closed), **Closed**, **All**.
  Counts honour the search and assignee filters. Stages come from each form's
  latest published version; a stage removed from the form still shows while
  responses hold it.
- Search matches the short reference (with or without the dash, any case) or
  any text in the answers. Pages of 50, newest first.
- Every change locks the response row, checks it, updates it and writes the
  activity entry in one transaction, so two people can't both record a
  decision. Activity entries carry what changed (`from`/`to`, the outcome and
  reason); undoing a decision keeps the old one in the log.
- Closing keeps the stage and decision. While closed, the stage and decision
  can't change until it's reopened. Some outcomes need a reason
  (`reasonRequiredFor`, default `rejected`).
- Notes are internal (never shown to the respondent); only the author can
  change their note.
- Deleting (admins) removes the response, notes and activity. Its uploads are
  detached and marked stale, and the clean-up job deletes them from storage.
- Redacting (admins, `/docket/responses/<id>/redact`): `inbox.redact(session, id,
  { fields: ids | "all", notes })` takes answers out of the response and its
  earlier revisions and detaches their files as deleting does, while the stage,
  decision and history stay. Calculated values worked out from a redacted answer
  go with it, as they can say what it was. `redactionPlan` says what will go, for
  the confirmation. The `redacted` activity entry has question IDs only. After
  that the response is shown as stored (`evaluateForm`'s `redacted` option), not
  worked out again, and a receipt still waiting to go out is dropped. The reason
  for a decision isn't redacted, since the log that has it is write-once.
- Retention: `applyRetention(db)` deletes submitted responses older than the
  form's `retention.deleteAfterDays`; `pnpm --filter web db:cleanup` runs it.
- Over-limit responses are counted in a banner on the inbox and tagged on
  their row; they're never hidden.
- The response page shows the answers as the version they were filled
  against (`AnswerList`), files as downloads, the case panel (stage, decision,
  assignee, close, record and deletion), notes and activity. On phones the
  inbox rows become stacked cards and the case panel moves above the answers.
- Status shapes never rely on colour: filled amber circle = first stage (new),
  ring = later stage, square = decided, box with a bar = closed.
- Left for later (GitHub issues): sortable columns, keyboard shortcuts, bulk
  actions, "waiting" days and target times.

**Step 10 notes**

- `inbox.exportResponses(session, formId, "csv" | "json", filters)`; the
  download links are on the inbox (when a form is chosen, using the current
  filters) and in the form's Export panel. Editors and admins only. Each
  exported response gets an `exported` activity entry naming who took it.
- CSV columns: `reference, response_id, submitted_at, form_version, status,
  outcome, outcome_reason, closed_at, assignee, over_limit, redacted_fields`, then one column
  per field ID. Fields from every published version are included (newest
  version's order, then fields only older versions had), so old responses
  never lose a column. Questions with "Other" get an `<id>_other` column.
  Repeating groups get numbered columns, `group.1.field`, `group.2.field`, up
  to the most rows any exported response has.
- Values are stored values (option values, ISO dates, `true`/`false`); lists
  are joined with `; ` and files are listed by name. Text that a spreadsheet
  would run as a formula gets a leading apostrophe. UTF-8 with a byte-order
  mark and CRLF line ends, so Excel opens it correctly.
- JSON is `{ format: "docket.responses", formatVersion: 1, form, exportedAt,
  responses }`, each response in the portable response record format.
- Theming: colours, corner radius and the font setting (system, or a font
  self-hosted on the platform) are edited in the builder's Theme tab with a
  contrast check, and applied to the respondent page as CSS variables. The
  "Made with Docket" footer can be turned off on every plan. A logo needs an
  upload flow for form assets and is left as a GitHub issue.
