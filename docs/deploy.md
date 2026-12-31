# Deploying

The public demo runs on Vercel, with a hosted Postgres behind a transaction
pooler and GitHub Actions for the schedule. The steps below set up exactly
that. A product starts the same way, without the demo, and then has
[a list of its own](#what-to-change-for-a-real-product). What is said about
Vercel's plans is from its documentation in December 2026.

## Two connection strings

| Setting                 | String                       | Used by                               |
| ----------------------- | ---------------------------- | ------------------------------------- |
| `DATABASE_URL`          | Pooled, in transaction mode  | The app, and the demo's nightly reset |
| `DATABASE_URL_UNPOOLED` | Direct, straight to Postgres | Migrations, which hold a session lock |

Through such a pooler, nothing may live on a database session: no `LISTEN`, no
`SET` outside a transaction, no temporary table, no named prepared statement.
Break this and it works on your machine and fails under load.
`session-state.test.ts` and `pooler.integration.test.ts` in `src/server/db`
guard it, against a stand-in for the pooler.

**Pool size.** `DATABASE_POOL_MAX` is 5 connections per function instance. The
app refuses to start with 1, since a write keeps one for its whole transaction.
Two small pools of 2 come on top: one for what has to commit while a request's
transaction is open, one for the mock providers. Raise the 5 only when the logs
show requests waiting for a connection.

**Idle transactions.** A migration sets the database to end a transaction that
has done nothing for a minute, or two parts of the app that wait for each other
could hold a customer's payments until somebody restarts something. Only the
owner of the database can set this. If your migrations run as another role, or
you restored from a dump, run it as the owner:

```sql
ALTER DATABASE <name> SET idle_in_transaction_session_timeout = '1min';
```

## Set it up

No script runs against the deployment and no secret of it is kept on a laptop.
The build migrates the database, and for the demo a route fills it.

### 1. The database

Add a Postgres from Vercel's marketplace to the project. It sets both connection
strings. The demo needs a new, empty one, because it is emptied every night.

Previews need a database of their own, or, for the demo, `DEMO_MODE=on` as well.
A preview with demo mode off on the demo's database runs the product, unguarded,
on it.

### 2. The settings of the app

Set these before the first deploy. A changed setting counts only from the next
build.

| Setting                                 | Value                                                                                 |
| --------------------------------------- | ------------------------------------------------------------------------------------- |
| `DATABASE_URL`, `DATABASE_URL_UNPOOLED` | The marketplace sets them                                                             |
| `AUTH_SECRET`                           | `openssl rand -base64 32`                                                             |
| `CRON_SECRET`                           | `openssl rand -hex 32`. Vercel sends it to the routes in `vercel.json` by itself      |
| `NEXT_PUBLIC_SITE_URL`                  | The address people browse, such as `https://demo.example.org`                         |
| `MIGRATE_ON_DEPLOY`                     | `on`                                                                                  |
| `DEMO_MODE`                             | `on` for the demo. It is read at build time too                                       |
| `ANALYTICS_ENABLED`                     | `true` for Vercel Web Analytics on the marketing pages. Optional                      |
| `DEPOSIT_HOLD_DAYS`                     | Optional, 5: how long a deposit cannot leave ([limits](limits.md))                    |
| `RECOVERY_HOLD_HOURS`                   | Optional, 24: nothing leaves after an account was recovered ([why](auth/recovery.md)) |

**Settle on the host name before people add passkeys.** A passkey belongs to
its exact host. Move to another domain, or drop the `www.`, and every one of
them is useless.

For the demo, leave the rest unset. The app
[refuses to start](demo.md#when-it-refuses-to-start) on anything it cannot run on.

### 3. The settings of the repository

In GitHub, under Actions:

- the **variable** `SITE_URL`, the address of the deployment. The tick, the
  smoke tests and the demo's reset are skipped without it;
- the **secret** `CRON_SECRET`, the same value as the app's;
- for the demo, the **variable** `DEMO_MODE`, `on`.

### 4. The first deploy

Push to the production branch. `vercel.json` runs `pnpm build && pnpm deploy:migrate`.

### 5. One call to the reset route

For the demo only. In Actions, run "Demo reset" with "force" ticked. Its summary
says "Demo reset: built". This marks the database as the demo's and builds its
world. It refuses a database that holds anyone else. If you skip it, the nightly
call does the same.

### 6. Check that it worked

- `/api/health` answers `{"status":"ok","database":"ok"}`. This is also the first
  test against the real pooler.
- `/api/version` has the commit you deployed, and `"demo": true` on a demo.
- The Tick workflow, run by hand, passes and prints its counts.
- On a demo, continue as Jordan and withdraw: the code the dialog offers works.

### 7. Watch the allowance

A Hobby project that uses up its month can be paused until the next one. Turn on
usage notifications, and spend management on a paid plan. Where the plan has
firewall rules, rate limit `/api/demo/*` and `/api/auth/*` there, a little looser
than the app does. The app's own limits each cost a function call and a query.

## Migrations on deploy

`pnpm deploy:migrate` runs after the build, in production only and with
`MIGRATE_ON_DEPLOY=on`. A preview never migrates: its code may never ship. A
failed migration fails the build, and the old deployment keeps serving. So does
a `DATABASE_URL` that names another database than the one it migrated.

**Every migration has to work with the code before it and after it**, because
the old deployment serves on the new schema for minutes, or for good if the
build fails. Expand, then contract:

1. Add the column, table or index, nullable or with a default. Deploy code that
   writes both and reads the new one.
2. Drop the old one in a later deploy, once nothing reads it.

A rename is an add, a copy and a drop, over two deploys.

Migrations run while requests do. One that needs a busy table waits half a
second, lets go and tries again, for about a minute and a half. Then the build
fails and names it. The migrations before it stay applied.

**Large tables.** Creating an index blocks writes to its table. A few hundred
thousand rows take a second or less. For many millions, build it before the
deploy with `CREATE INDEX CONCURRENTLY`, under the same name: migrations use
`IF NOT EXISTS` and skip it. An index whose build was cut off is skipped as well,
and Postgres never uses it. So check first, and drop and rebuild what this finds:

```sql
SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;
```

### Rolling back

Vercel's instant rollback changes the code, and leaves the schema and the
records. **It is safe only between two deploys with the same migrations.** Older
code answers 500 on a record in a state it does not know, and it pays out
without the checks that came later, such as the Travel Rule or the second
approval. Instead:

1. If money may move wrongly, turn on
   [the emergency stop](runbooks/stuck-background-work.md#2-the-emergency-stop).
   Work waits, and nothing is lost.
2. Go forward: revert the commit at fault, keep its migrations, deploy.
3. If the old code has to run, give it a database backup from before the
   migrations, and lose everything since.

## What to change for a real product

- **A new database.** Never `pnpm demo:seed` it: the personas' passwords are
  public, and one of them is an admin.
- **No demo.** Leave `DEMO_MODE` unset on Vercel and in GitHub, and take
  `/api/cron/demo-reset` out of `vercel.json`, or it answers 404 every night.
- **A paid plan.** Hobby is for personal, non-commercial use.
- **[A scheduler that keeps its times](#the-tick-has-to-keep-its-times).** Do not
  launch on GitHub's.
- **Required checks on `main`.** Vercel builds and migrates on push. It does not
  wait for CI unless you tell it to.
- **Someone on call.** Set `ALERTS_PROVIDER=webhook`, `ALERT_WEBHOOK_URL` and
  `HEARTBEAT_URL`, then [make one alert on purpose](alerts.md#setting-it-up).
- **Real providers.** [One adapter per kind](providers/README.md#adding-a-real-adapter).
- **Sign-up.** `AUTH_SIGN_UP_ENABLED=true`, if people create their own accounts.
- **Your limits.** Over 24 hours and 30 days in `src/domain/limits/levels.ts`, and
  for one request next to each flow in `src/domain`. The demo's caps are separate.
- **Backups, and a restore you have rehearsed.** A restored ledger has forgotten the
  payouts since the backup, and still adds up. The customer can send the same money
  again. Follow [the runbook](runbooks/restoring-a-backup.md).
- **Secrets you can rotate.** With real users, rotate `AUTH_SECRET`
  [with versions](runbooks/secret-rotation.md), or their authenticators stop
  working.
- **Client addresses.** Behind a CDN or another proxy, Vercel sees only the
  proxy, and every limit per address counts its few addresses for everyone.
- **The ledger store**, before the first start. TigerBeetle needs a private
  network and processes that stay up, so not Vercel
  ([what it takes](ledger-tigerbeetle.md#before-you-start-on-it)). `/api/health`
  then answers 503 while it is unreachable. Page on that, but do not let a load
  balancer act on it: every process fails at once.

## The tick has to keep its times

`/api/cron/tick` runs background work that no request is there to run: retries,
deposits nobody is watching, bank statements. In a quiet hour, money is as late
as the next tick.

Vercel's Hobby plan runs a cron job once a day, somewhere within its hour, so
the tick comes from GitHub Actions. `tick.yml` asks for one every 15 minutes. On
the public demo it came 54 times in 18 days, where about 1,700 were due, once
after 20 hours. A demo survives that, because each visitor's request runs
background work too. A product does not.

Use anything that sends a `POST` with a bearer token on time:

- **Vercel's own cron**, on Pro. Add the tick to `vercel.json`, let the route
  answer `GET` as the daily one does, and delete `tick.yml`.
- **Your cloud's scheduler**, or a cron service. Give it `CRON_SECRET`, a timeout
  above a minute, and no retry.
- **A process of your own** that calls `runBackgroundWork` in a loop, with
  `isScheduled: true`, or the app reports the schedule as dead.

Run it every minute, and at least every 15. Set `SCHEDULE_LATE_AFTER_MINUTES` to
three times the interval, 5 or more, and [an alert](alerts.md) says when it stops.
