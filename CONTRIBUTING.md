# Contributing to HirePug

Thank you for helping. HirePug is small on purpose: a hiring tool a five-person company can run itself. Changes that keep it simple are the easiest to accept.

## Before you start

- For anything bigger than a small fix, open an issue first and describe the problem. That saves you work on something that does not fit.
- One change per pull request, with tests.

## Setting up

Follow [Development](README.md#development) in the README. You need Bun and Docker.

## Checks

Every pull request must pass the same checks as CI:

```bash
bun run check       # typecheck, lint, unit tests
bun run build
bun run test:e2e    # browser tests against the build
```

The tests create their own databases (`hirepug_test` and `hirepug_e2e_*`) on the Postgres server in `DATABASE_URL`, and never touch your development data.

## How the code is organised

- `src/routes`: pages and API routes (TanStack Start file routes).
- `src/lib/functions`: server functions. Every one that touches private data uses a middleware from `src/lib/middleware.ts`.
- `src/server/db`: the data-access layer. Its functions take the organization's id from the signed-in member, never from the browser. Those about jobs and applications take the whole `Viewer`, because members see only the jobs they are on, and their role on a job decides what they can do there: see `src/server/db/job-access.ts`, and `rolesWith` in `src/lib/jobs.ts`. A new one must check a right, such as `seeCandidates`. Read candidates and applications through `candidate` and `application`, which leave out who is in Recently deleted, and write them through `candidateTable` and `applicationTable`.
- `src/server/drivers`: storage, email and billing, each chosen with a setting.
- `drizzle/`: SQL migrations. After changing `src/server/db/schema.ts`, run `bun run db:generate --name <what-changed>` and commit the result.

A few rules:

- Read the current documentation of a library before using it. TanStack Start's own skills are listed with `bunx --no-install --package @tanstack/intent intent list`.
- Pin exact dependency versions.
- New settings go in `src/server/env.ts`, `.env.example` and `docs/configuration.md`.
- Nothing about candidates in logs, the audit log or job payloads. The exceptions are the jobs that send emails and webhook deliveries: they hold names and email addresses on purpose, and are deleted with the candidate.

## Screenshots

`bun scripts/screenshots.ts` takes the screenshots in `docs/screenshots` from the demo company. Run `bun run build` first.

## Licence

By contributing, you agree that your contribution is licensed under the [AGPL-3.0](LICENSE), like the rest of HirePug.
