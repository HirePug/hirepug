<img src="public/logo.svg" alt="HirePug" height="64">

> [!WARNING]
> **HirePug is at an early stage and not ready yet. Do not use it in production.**
> Anything can still change, and an update can break your setup or delete data. Try it out, but keep real candidates out of it for now.

HirePug is an open-source applicant tracking system for small teams. Post jobs, receive applications on a hosted careers page, and move candidates through a hiring pipeline together.

![The pipeline of a job, with candidates in columns from Applied to Hired](docs/screenshots/pipeline.png)

- **Jobs and a careers page** that search engines understand, and a widget for your own website.
- **A pipeline** per job, with drag and drop, notes, reviews with scorecards, and interviews, which you can also see in your own calendar.
- **A talent pool** for good people whom you cannot hire now, also if they never applied.
- **Email** to candidates from templates, with calendar invitations for interviews, and automatic emails after someone is moved to a stage.
- **Reports** on applications, stages, time to hire, time to first reply, job views and sources, and CSV exports.
- **Privacy**: delete or export a candidate, set how long to keep them, with and without their consent, and an audit log.
- **No per-seat pricing, no limits**: your whole team, on your own server.

| Home                                                                               | Careers page                                                                 |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| ![Home, with the next interview and the day's schedule](docs/screenshots/home.png) | ![A company's careers page with its open jobs](docs/screenshots/careers.png) |

## Quick start

You need Docker with Compose.

```bash
cp .env.example .env
docker compose up
```

Open http://localhost:3000. To use another port, change `PORT` and `APP_URL` in `.env`.

For a real deployment, read [docs/self-hosting.md](docs/self-hosting.md). Every setting is listed in [docs/configuration.md](docs/configuration.md).

## Development

You need [Bun](https://bun.com) 1.5.0 or later and Docker.

```bash
bun install
cp .env.example .env
docker compose up -d postgres
bun run db:migrate
bun run dev
```

| Command               | What it does                                                                                                              |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `bun run check`       | Typecheck, lint and unit tests                                                                                            |
| `bun run build`       | Production build in `.output`                                                                                             |
| `bun run start`       | Run the production build                                                                                                  |
| `bun run test:e2e`    | Playwright tests against the production build (run `bun run build` first)                                                 |
| `bun run db:generate` | Create a migration from schema changes                                                                                    |
| `bun run db:migrate`  | Apply migrations                                                                                                          |
| `bun run db:seed`     | Add a demo company, on localhost only. `--email=… --password=…` sets the login; `--large` adds 5,000 applications instead |

The unit and e2e tests need the Postgres server from `DATABASE_URL`. They create their own `hirepug_test` and `hirepug_e2e_*` databases and never touch your development data.

Before the first e2e run, install the browser with `bunx playwright install chromium`.

To contribute, see [CONTRIBUTING.md](CONTRIBUTING.md). To report a security problem, see [SECURITY.md](SECURITY.md).

## Licence

HirePug is free software under the [GNU Affero General Public License v3.0](LICENSE) (AGPL-3.0-only). If you run a modified version as a network service, you must offer its source code to its users.
