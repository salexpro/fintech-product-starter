# 0002: Postgres through Drizzle and node-postgres

Status: accepted

Date: 2026-11-29

## Context

Money movement needs things only a relational database gives in one
place: transactions, row locks, unique indexes, CHECK constraints and
triggers. The rules that keep balances right should hold even when
application code has a bug, so they belong in the database.

The data layer also has to:

- show the SQL it runs, because the important queries use
  `FOR UPDATE SKIP LOCKED`, `ON CONFLICT` and advisory locks
- give typed rows without a code generation step
- produce migrations as plain SQL files a reviewer can read
- run on serverless, where many short-lived instances each open their
  own connections

## Decision

- **Postgres 17** is the only data store. No Redis and no queue service.
- **Drizzle ORM** defines the schema in TypeScript
  (`src/server/db/schema`) and builds queries. Anything it has no helper
  for is written with its `sql` template, still parameterized.
- **node-postgres (`pg`)** is the driver. It is the most widely
  supported one, and hosted Postgres services and poolers all speak it.
- **Migrations are SQL files** in `src/server/db/migrations`.
  `pnpm db:generate` writes them from the schema, and they are committed.
  Triggers and functions, which Drizzle does not model, go in
  hand-written migrations made with `drizzle-kit generate --custom`.
  `pnpm db:migrate` applies whatever has not run yet, each in a
  transaction of its own. It runs next to the app, so one that meets a
  table in use lets go and tries again, and a request hardly ever fails
  because of it ([deploy](../deploy.md#migrations-on-deploy)).
  drizzle's own runner puts all of them into one transaction and waits
  without an end.
- **Amounts are `numeric(38,0)`**, mapped to `bigint` (see ADR 0003).
- **Fixed lists are `text` with a CHECK**, not Postgres enums. A new
  value is then a one-line migration instead of an `ALTER TYPE`.
- **One small pool per instance** (`src/server/db/client.ts`): five
  connections by default, closed quickly when idle. `withTx` runs a unit
  of work in one transaction. The mock providers have a pool of two of
  their own, opened on the first mock call
  ([ADR 0011](0011-mock-providers-by-default.md)).
- **No session state.** Locks are transaction scoped
  (`pg_advisory_xact_lock`, row locks), and nothing uses `LISTEN`,
  session variables or named prepared statements. The app therefore
  works behind a transaction pooler such as PgBouncer.
- **Functions take the client as an argument** (`post(tx, about, journal)`,
  `append(tx, event)`), so a caller can put several writes in one
  transaction and tests can point them at their own database.

## Consequences

- Invariants are enforced twice: once in the domain code, where the
  error is friendly, and once in the database, where it cannot be
  skipped.
- Schema files use relative imports only, because drizzle-kit loads them
  outside the app's build.
- Changing a constraint or trigger means writing SQL by hand. That is
  the price of having them at all.
- Migrations should follow expand and contract: add first, switch the
  code, remove later, so a deploy never needs the old and new code to
  agree on one schema at the same instant.
- Tests that touch the database run against a real Postgres 17, not a
  mock or an in-memory stand-in.
