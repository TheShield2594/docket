# Platform

Self-hosted, privacy-first small apps. This repo is the platform monorepo; its
first module is **Docket**, a form builder where every response becomes an item
on a docket with a status, an owner and a history.

## Layout

- `packages/docket`: `@platform/docket`
  - `src/schema`: form definition and response schemas (Zod) and TypeScript types
  - `src/logic`: the expression language: parser, evaluator, functions, form analysis
  - `src/validate.ts`: full validation of a form definition (shape → structure → logic)
  - `fixtures/`: example forms used in tests and docs
- `docs/design`: design proposals and decisions

## Development

```bash
pnpm install
pnpm test
pnpm typecheck
```

Coverage for the schema and logic modules (thresholds are enforced):

```bash
pnpm --filter @platform/docket test:coverage
```
