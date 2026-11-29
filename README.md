# Fintech Product Starter

A Next.js starter for fintech products, with money movement, compliance
and security worked out from the first commit.

> **Work in progress:** being rebuilt into a fintech product starter.
> Version 0.2 adds the money core. Sign-in, the API and the product flows
> come next, and this README grows with them.

## What works today

**Money core**

- **Exact money.** Amounts are `bigint` minor units from the form field
  to the database, with one rounding rule for trades.
  [ADR 0003](docs/adr/0003-money-as-bigint.md)
- **Double-entry ledger.** Every balance change is a balanced journal.
  Postgres itself keeps customer balances at or above zero and rejects
  edits to posted entries. [docs/ledger.md](docs/ledger.md)
- **Idempotent writes.** A key from the client, a record on the server
  and a hash in the ledger, so a retry or a double click runs the work
  once. [ADR 0005](docs/adr/0005-four-layer-idempotency.md)
- **Transactional outbox.** Follow-up work is saved in the same
  transaction as the change that causes it, then handled once and in
  order, with retries, a dead state and an emergency stop.
  [ADR 0006](docs/adr/0006-postgres-outbox.md)
- **Audit log.** Who did what and what changed, in a table that rejects
  `UPDATE` and `DELETE`, with secrets removed before a row is written.
- **Amount components.** `AmountInput`, `AmountDisplay` and
  `CurrencyBadge` work on decimal strings and never on floats.

**Foundation**

- Next.js 16 App Router, React 19, TypeScript 6 and Tailwind CSS v4 in a
  pnpm workspace.
- Design tokens and a UI kit with a Storybook story for every state. The
  component library is published at https://ui.fintech-starter.salex.pro.
- Security headers and a report-only Content Security Policy.
- Environment validation at boot. Production refuses placeholder values.
- Lint, type checks, unit tests, integration tests against a real
  Postgres and a production build on every change.
- Supply-chain guards: new package versions wait 7 days, install scripts
  need approval, and a leak scan runs before every push.

The app itself is still the landing page. Nothing it serves reads the
database yet: the money core is a tested library that the next versions
put behind an API and screens.

## Quickstart

You need Node 24, pnpm 10 (`corepack enable` sets up the pinned pnpm) and
Docker for the database.

```bash
pnpm i
docker compose up -d   # Postgres 17 on localhost:5432
pnpm db:migrate        # create the tables
pnpm db:seed           # assets, instruments, platform ledger accounts
pnpm dev
```

Open http://localhost:3000. Copy `.env.example` to `.env.local` to change
settings; the defaults work for local development. Without a
`DATABASE_URL`, development uses the database that `docker compose`
starts.

Stop the database with `docker compose down`. Add `-v` to delete its
data.

## Tests

```bash
pnpm test               # unit and component tests, no database
pnpm test:integration   # against a real Postgres 17, needs Docker
pnpm check              # lint, types and both of the above
```

The integration tests do not use the `docker compose` database. They
start a container of their own, apply the migrations to a template
database once and give each test file a fresh copy of it. To run them
against a Postgres you already have, set `TEST_DATABASE_URL` to a user
that may create databases.

They cover what mocks cannot show: 20 requests with one idempotency key
run their work once, four outbox workers handle each event once and in
order, parallel postings to one account add up, and the database refuses
a negative balance or an unbalanced journal even when the application
code is bypassed.

## Scripts

| Script                  | What it does                                         |
| ----------------------- | ---------------------------------------------------- |
| `pnpm dev`              | Runs the app in development mode                     |
| `pnpm build`            | Builds the app for production                        |
| `pnpm start`            | Serves the production build                          |
| `pnpm storybook`        | Runs Storybook for the UI kit on port 6006           |
| `pnpm build-storybook`  | Builds Storybook as a static site                    |
| `pnpm lint`             | Runs ESLint                                          |
| `pnpm typecheck`        | Checks types in the app and the packages             |
| `pnpm test`             | Runs the unit and component tests once               |
| `pnpm test:integration` | Runs the integration tests against Postgres (Docker) |
| `pnpm test:watch`       | Runs the unit and component tests on every change    |
| `pnpm check`            | Lint, typecheck and every test, as CI runs them      |
| `pnpm db:generate`      | Writes a migration from changes to the schema        |
| `pnpm db:migrate`       | Applies migrations that have not run yet             |
| `pnpm db:seed`          | Writes reference data. Safe to run again             |
| `pnpm db:studio`        | Opens Drizzle Studio on the database                 |
| `pnpm format`           | Formats the code with Prettier                       |
| `pnpm leak-scan`        | Checks files and commits against a private denylist  |
| `pnpm analyze`          | Opens the production bundle analyzer                 |

## Layout

- `src/app`: the Next.js app. Marketing pages sit in `(marketing)`.
- `src/domain`: the rules, as pure TypeScript: money, ledger, audit,
  outbox and idempotency. It imports nothing but itself and zod, so it
  can move to another service unchanged.
- `src/server`: code that runs on the server only: environment, the
  database (schema, migrations, seed), and the ledger, audit, outbox and
  idempotency stores.
- `src/lib`: code that may run in the browser. It never imports
  `src/server`.
- `packages/design-tokens`: colour, type, radius, shadow and motion
  tokens for Tailwind CSS v4, with light and dark themes.
- `packages/ui`: the component kit, one folder per component with its
  stories. See its [README](packages/ui/README.md) for the conventions.
- `docs`: the ledger guide and the decision records.

ESLint and a unit test enforce the import rules between `src/domain`,
`src/lib` and `src/server`.

## Docs

- [The ledger](docs/ledger.md): accounts, buckets, the journal each flow
  posts, and the rules the database enforces.
- Decision records:
  - [0002: Postgres through Drizzle and node-postgres](docs/adr/0002-drizzle-and-postgres.md)
  - [0003: Money is a bigint count of minor units](docs/adr/0003-money-as-bigint.md)
  - [0004: A double-entry ledger with balance buckets](docs/adr/0004-ledger-buckets.md)
  - [0005: Idempotency in four layers](docs/adr/0005-four-layer-idempotency.md)
  - [0006: A transactional outbox in Postgres](docs/adr/0006-postgres-outbox.md)
  - [0007: Background work without a worker process](docs/adr/0007-background-work-on-serverless.md)

## License

[MIT](LICENSE)
