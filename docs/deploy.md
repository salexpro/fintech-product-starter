# Deploying

This is how the public demo is set up from nothing: a Vercel project, a
hosted Postgres reached through a connection pooler, and a GitHub
repository that runs the scheduled tick. Every setting is named here,
never given a value. The end of the page says what to change for a real
product.

The facts about the platform and the database below come from their own
documentation, as of December 2026. Check them again before you rely on
one: plans change.

## What runs where

- **The app** runs as serverless functions on Vercel. Each function
  instance has its own small pool of database connections.
- **The database** is a hosted Postgres from the platform's marketplace.
  It gives two connection strings: a pooled one, through a pooler in
  transaction mode (PgBouncer, `pool_mode=transaction`), and a direct
  one, straight to Postgres.
- **The tick** runs background work from GitHub Actions
  (`.github/workflows/tick.yml`), which is asked for a run every 15
  minutes and comes far less often
  ([what that means](#the-tick-has-to-keep-its-times)). The platform's
  own cron runs the daily route once a day (`vercel.json`). Why there are
  two is in [ADR 0007](adr/0007-background-work-on-serverless.md).
- **The nightly reset** empties the demo and builds its world again. See
  "The demo world and its reset" in [docs/demo.md](demo.md).

## Which connection string for what

| Who                          | Uses                              | Why                                                                                                                       |
| ---------------------------- | --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| The app                      | `DATABASE_URL`, the pooled string | Many short-lived instances. The pooler shares a few server connections among them.                                        |
| Migrations, during the build | `DATABASE_URL_UNPOOLED`, direct   | The database's documentation lists schema migrations under "use a direct connection". The step also holds a session lock. |
| The nightly reset            | `DATABASE_URL`, the pooled string | It runs in the app, in one transaction, and keeps nothing on the session.                                                 |
| The scripts                  | a local `DATABASE_URL`            | They are for a database on this machine. The deployment is migrated by its build and set up and reset by its route.       |

The app works through a pooler in transaction mode because it keeps
nothing on a database session: its locks end with their transaction,
and it uses no `LISTEN`, no `SET` outside a transaction, no temporary
table and no prepared statement by name. Two tests hold it to that.
`src/server/db/session-state.test.ts` reads the source for each of
those. `src/server/db/pooler.integration.test.ts` runs snapshot reads,
the outbox and its drain, an idempotent write, a rate limit, a role
change, a sign-in with a second factor and a write behind step-up
through a stand-in for such a pooler, one that hands every
transaction to the next connection, and then asks each connection what
it still holds. That is a stand-in, not the real pooler: the health
check after a deploy is the check against the real one.

The database's pooler takes up to 10,000 client connections and keeps
a pool of server connections per user and database. The platform's
marketplace integration sets `DATABASE_URL` to the pooled string and
`DATABASE_URL_UNPOOLED` to the direct one, which are the two names the
app reads.

### Pool size per function instance

`DATABASE_POOL_MAX` is how many connections one instance opens, at
most. Leave it at the default, 5.

- A request that writes holds one connection for its transaction. With
  1, every other request would wait for it, so the app refuses to start
  with that.
- What has to commit while that transaction is open, the audit row of a
  refusal and the use of a passkey challenge, goes through a pool of its
  own, of 2 more (`IMMEDIATE_POOL_MAX`). On the app's pool, a burst of
  such requests could hold every connection, each waiting for another.
- The mock providers keep a pool of their own, of 2 more
  (`MOCK_PROVIDER_POOL_MAX`), opened only when a mock is called. With
  the defaults an instance opens at most 9, and at most 7 on real
  providers. Both small pools open on first use and close when idle.
- An instance serves several requests at once, so the pool is shared
  by them, and an idle connection is closed after 10 seconds.
- With the pooled string these are connections to the pooler, not to
  Postgres, so the number of instances matters far less. Raise the
  setting only if the logs show requests waiting for a connection.

**A transaction that does nothing for a minute is ended**, and gives its locks
back. Without that, two parts of the app that wait for each other, one of them
outside the database, would keep a customer's payments waiting until somebody
restarts something. A migration sets it on the database itself
(`idle_in_transaction_session_timeout`), so it holds through a pooler too. Only
the owner of a database can. When the role that migrates is not the owner, the
migration goes on without it, and the owner runs
`ALTER DATABASE <name> SET idle_in_transaction_session_timeout = '1min'`.

The platform's guide to connection pooling suggests a short idle
timeout and attaching the pool to the function, so idle connections
close before an instance is suspended. The app does the first. The
second needs the platform's functions package, which the app does not
use yet.

## Set it up from nothing

Five steps: create the database, set the app's settings, set the
repository's, deploy, and make one call to the reset route. No script runs against the deployment, and
no secret of it is kept on a laptop: every setting goes into the
platform or the repository, the build migrates the database, and the
route builds the world.

### 1. The database

1. In the Vercel project, add a Postgres database from the marketplace
   and connect it to the project. Use a new, empty database: the demo
   is emptied every night, and the first reset refuses a database that
   holds anyone who is not a demo persona.
2. Check that the project now has `DATABASE_URL` (pooled) and
   `DATABASE_URL_UNPOOLED` (direct), for Production.
3. Previews: wherever the demo's database can be reached, demo mode
   has to be on, so set `DEMO_MODE=on` for Preview as well. Or give the
   previews a database of their own. A preview with demo mode off and
   the demo's database would run the product's flows, unguarded, on the
   demo's data.

### 2. The settings of the app

Set these in the Vercel project, for Production, and for Preview where
the previews share the database. A setting changes a deployment only
when it is built again, so set them before the first deploy or
redeploy after.

| Setting                 | Value                                                                                                                              | Needed              |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------- |
| `DEMO_MODE`             | `on`. Read at build time too: the prerendered landing page carries the way into the demo                                           | yes                 |
| `DATABASE_URL`          | the pooled connection string                                                                                                       | yes                 |
| `DATABASE_URL_UNPOOLED` | the direct connection string                                                                                                       | for migrations      |
| `AUTH_SECRET`           | 32 characters or more, made with `openssl rand -base64 32`. Demo mode refuses the public development value                         | yes                 |
| `CRON_SECRET`           | 16 printable characters or more, with no spaces, such as `openssl rand -hex 32`                                                    | yes                 |
| `NEXT_PUBLIC_SITE_URL`  | the address people browse, such as `https://demo.example.org`                                                                      | yes                 |
| `MIGRATE_ON_DEPLOY`     | `on`, to apply migrations while the production deployment builds                                                                   | yes, for this setup |
| `DATABASE_POOL_MAX`     | leave unset for 5                                                                                                                  | no                  |
| `DEPOSIT_HOLD_DAYS`     | leave unset for 5: the days in which a deposit cannot leave. `0` turns that off ([limits](limits.md))                              | no                  |
| `RECOVERY_HOLD_HOURS`   | leave unset for 24: the hours in which nothing leaves an account somebody got back into. At least 1 ([recovery](auth/recovery.md)) | no                  |
| `ANALYTICS_ENABLED`     | `true` for Vercel Web Analytics on the marketing pages                                                                             | no                  |

Choose `NEXT_PUBLIC_SITE_URL` with care: a passkey belongs to its exact
host. Moving the site to another domain, or from `www.` to the bare
name, makes every passkey people have added useless, and a preview on
another host cannot use them. People then sign in with their password
and code, and add new ones.

Leave every provider setting (`KYC_PROVIDER`, `KYB_PROVIDER`, `SCREENING_PROVIDER`,
`RAILS_PROVIDER`, `CUSTODY_PROVIDER`, `ISSUER_PROVIDER`, `EMAIL_PROVIDER`,
`BROKER_PROVIDER`, `MARKET_DATA_PROVIDER`, `STATEMENTS_PROVIDER`,
`TRAVEL_RULE_PROVIDER`, `ALERTS_PROVIDER`), the `TRAVEL_RULE_*` amounts
and days, `AUTH_PROVIDER`, `LEDGER_STORE` and
`AUTH_SIGN_UP_ENABLED` unset. Their defaults are what the demo needs,
and in demo mode the app refuses to start on anything else
([docs/demo.md](demo.md)). `HEARTBEAT_URL` works in the demo too: a
service outside then tells you when its background work has stopped
([docs/alerts.md](alerts.md#who-tells-you-when-what-breaks)).

Make the two secrets on your own machine and paste them straight into
the setting. Keep no copy in a file.

The platform sends `CRON_SECRET` by itself, as a bearer token, to the
routes `vercel.json` schedules: the daily run and the nightly reset,
`/api/cron/demo-reset`.

### 3. The settings of the repository

In the GitHub repository's settings:

- a **variable** `SITE_URL`, the address of the deployment. Without it
  the workflows that call the app are skipped, the smoke tests too.
- a **variable** `DEMO_MODE`, `on`. The fallback of the nightly reset
  runs only where it says so.
- a **secret** `CRON_SECRET`, the same value as the app's. The tick
  (`.github/workflows/tick.yml`) and the fallback of the nightly reset
  (`.github/workflows/demo-reset.yml`) send it.

### 4. The first deploy

Push to the production branch, or deploy from the dashboard.
`vercel.json` builds with `pnpm build && pnpm deploy:migrate`. With
`MIGRATE_ON_DEPLOY` on, the second step creates the tables through the
direct connection, then checks through `DATABASE_URL` that the app's
database is the one it migrated.

### 5. One call to the reset route

The reset route builds the demo world on a database that holds nobody,
or only the personas, and is not yet marked as the demo's: the
reference data, the seven personas, their history, and the record that
makes the database the demo's, in one transaction. Make that call from
GitHub, which holds the secret:

1. In the repository's Actions, open the nightly reset workflow
   (`demo-reset.yml`) and run it by hand, with force.
2. It passes. Its log shows the route's sentence, "The database was set
   up as the demo, and its world built. This is world 1.", and the run's
   summary says "Demo reset: built".

Left alone, the platform's own nightly call makes the same first build,
between 04:00 and 04:59 UTC. It runs the same route every night after
that. The workflow is its fallback, due at 05:30 UTC and often hours late.

### 6. Check that it worked

```bash
curl https://demo.example.org/api/health
curl https://demo.example.org/api/version
```

- `/api/health` answers `{"status":"ok","database":"ok"}`. A 503 with
  `SERVICE_UNAVAILABLE` means the app cannot reach the database:
  check `DATABASE_URL`.
- `/api/version` answers the commit that was deployed and
  `"demo": true`.
- Open `/demo`, continue as Jordan, and make a withdrawal: it asks for
  a code, and the dialog offers one that works.
- In GitHub, run the Tick workflow by hand. It passes and prints the
  counts of the run.

### 7. Be told before the allowance runs out

The demo is open to anyone, and every request costs some of the plan's
monthly allowance. A project on the free plan can be paused once it is
used up, which takes the demo down until the month ends.

- Turn on the platform's usage notifications, and spend management on
  a paid plan, so a flood is seen while there is still time to act.
- Where the plan offers firewall rules with a rate limit, add one for
  `/api/demo/*` and one for `/api/auth/*`, looser than the app's own
  limits. Such a rule turns a flood away before it reaches a function,
  where the app's own limits each cost a call to the database.

### The scripts are for a local database

`pnpm db:migrate`, `pnpm demo:seed` and `pnpm demo:reset` are for a
database on this machine. The deployment does not need them: its build
migrates it, and its reset route sets it up and resets it with the
deployment's own `AUTH_SECRET`, the key that encrypts the personas'
authenticator secrets. A script run against it would need that key and
the connection string on a laptop. When a step fails, fix the setting
it names and run the step again where it ran: redeploy, or run the
workflow again.

## Migrations on deploy

`pnpm deploy:migrate` (`scripts/deploy/migrate.ts`) runs after the
build. It applies pending migrations only when both hold:

- `MIGRATE_ON_DEPLOY` is `on`. It is off unless set, and any value
  other than `on` or `off` fails the build.
- `VERCEL_ENV` is `production`. A preview never migrates: it may share
  the production database, and its code may never ship. On a Vercel
  build that does not name its environment, it fails rather than skip.

Otherwise it says why it did nothing and passes. It uses
`DATABASE_URL_UNPOOLED` when it is set, and `DATABASE_URL` otherwise,
with a warning. On the direct connection it holds a lock for the whole
run, so two builds that overlap take turns. Then it reads, through
`DATABASE_URL`, that the app's database has the newest migration, and
fails the build when the two settings name two databases. It never
seeds. A failed migration fails the build, says what the database said
and its code, never a connection string, and the deployment before it
keeps serving.

**They run next to the app** (`runMigrations` in `src/server/db/migrate.ts`).
A request may have one table and want another that the migration has. So a
migration waits half a second for a table, less than Postgres takes to call
it a deadlock. Then it lets go of everything, and starts again a moment
later. It is the migration that gives way. Once in a long while it is a
request all the same, when a migration waits for several tables one after the
other, together for more than that second. Nothing of the request is kept, and
it goes through when it is sent again.

Each migration is a transaction of its own. One that finds no gap in about a
minute and a half fails the build and names itself, and those before it stay:
they work with the old code too, as the next part says. The cleaning that
Postgres does of a table by itself (autovacuum) is ended for a migration, and
starts again later.

**An index on a large table stops the writes to it while it is built**, and
to every other table the same migration has changed by then. On a few hundred
thousand rows that is a second or less. On many millions, build it by hand
before the deploy, with `CREATE INDEX CONCURRENTLY` and the same name. The
migrations say `IF NOT EXISTS`, find it and go on.

- Look at it before you deploy:
  `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid`. An index
  whose build was cut off is in that list. Postgres never uses it, and a
  migration takes it for built. Drop it and build it again.
- Two cannot be built before, since the same migration adds the column they
  are on: `conversions_confirmed_idx` in 0062 and `customers_id_kind_unique`
  in 0056.
- `0067_customer_times` writes to every customer who came before it, in one
  transaction.

**Every migration has to work with the code before it and the code
after it.** The new schema is in place while the previous deployment
still serves requests, for as long as the build takes, and after it if
the build fails. So a change that would
break the old code is made in two steps, expand and then contract:

1. Expand: add the new column, table or index, nullable or with a
   default. Deploy code that writes both and reads the new one.
2. Contract: once nothing reads the old one, drop it in a later
   migration and deploy.

A rename is an add, a copy and a drop, over two deploys. The same rule
lets the tick keep running during a deploy.

The rule keeps the old code working for the length of a build. It does
not make the old code a place to go back to, as the next section says.

### Rolling back

An instant rollback changes the code and leaves the new schema and the
new records in place. **It is safe only between two versions with the
same migrations.** Going back to v1.0.2 or earlier, once the migrations
after 0050 have run, is not:

- **The demo's reset fails.** The old code empties the tables it knows,
  in one `TRUNCATE`. The new tables have foreign keys to them, and
  Postgres refuses to empty a table that another one refers to. The old
  world stays, and no night resets it. The same holds for the minutes
  between the migrations and the new code going live, when a reset that
  fails does no harm: run it again after.
- **Transfers answer 500.** The old code does not know the state
  `exchanging`. A customer with one such send cannot open their
  transfers, and nothing moves that send on.
- **The new checks are gone.** The old code pays a send out without the
  Travel Rule, asks no second person, and compares nothing with the
  bank.

What to do instead:

1. If money may move wrongly, turn on
   [the emergency stop](runbooks/stuck-background-work.md) first.
   Follow-up work then waits, and nothing is lost.
2. Go forward. Revert the commit at fault, or fix it, keep the
   migrations, and deploy that.
3. If the old code has to run, give it a database with the old schema: a
   backup from before the migrations, which loses everything since. For
   the demo, a new empty database will do
   ([set it up](#5-one-call-to-the-reset-route)).

A build that fails before the migrations have run changes nothing, and
the deployment before it goes on as it was.

### After a deploy to the demo

The deploy does not rebuild the demo's world. When a release changes
what the world holds, as the Travel Rule did, reset it at once: in the
repository's Actions, open "Demo reset" (`demo-reset.yml`), press "Run
workflow" and tick "force". It needs the variables and the secret of
[step 3](#3-the-settings-of-the-repository). Addresses saved before the
Travel Rule do not say who receives, so until the reset the tour's
withdrawal is refused with 409 `DESTINATION_DETAILS_NEEDED`. A reset
signs every visitor out.

## The plan's limits that matter

From Vercel's own pages, for the Hobby plan:

- **Scheduled jobs:** the platform's cron runs at most once a day, and
  only to the hour: a job for 04:00 runs at some time between 04:00 and
  04:59. That is why the tick runs from GitHub Actions, which has times of
  its own ([below](#the-tick-has-to-keep-its-times)). Pro runs jobs as
  often as once a minute, on the minute.
- **Function duration:** 300 seconds at most, which is also the
  default. Background work keeps its budget below it (ADR 0007), and
  the nightly reset has to finish well inside it.
- **Builds:** one at a time. A second push waits for the first build.
- **Commercial use:** the terms limit the Hobby plan to personal or
  non-commercial use. A demo kept as a portfolio fits. A product that
  earns money, or one run for a business, needs a paid plan.

## What to change for a real product

- **Start on a database of its own.** Give a real product a new
  database, not the demo's. A demo database keeps its `demo_meta` row,
  and the reset leaves alone one that holds anyone the demo did not
  make, but delete that row all the same if a former demo database is
  ever reused, before it holds anyone else.
- **Turn demo mode off.** Remove `DEMO_MODE`, on the platform and in
  the repository's variables. The banner, the `/demo` page and its
  routes, the demo's caps and write budgets, the reset and the demo
  scripts all stop. A deployment that is not the demo also removes the
  `/api/cron/demo-reset` entry from `vercel.json`, so the platform does
  not call a route that is not there every night. Never run
  `pnpm demo:seed` on a real database: the personas' password and
  authenticator secrets are public. `pnpm db:seed` leaves them out of a
  database that is not on this machine while demo mode is off.
- **Somebody who is told.** Set `ALERTS_PROVIDER` to `webhook`, with the
  address of a chat in `ALERT_WEBHOOK_URL`, and give `HEARTBEAT_URL` a
  service that expects a call after every scheduled run. Try it on a
  staging deployment: turn on the emergency stop, leave it on, and see the
  message arrive ([docs/alerts.md](alerts.md#setting-it-up)).
- **Real providers.** Set each provider setting to a real adapter
  ([docs/providers](providers/README.md)), with its own credentials.
- **Sign-up.** Set `AUTH_SIGN_UP_ENABLED` to `true` if people create
  their own accounts, and decide what identity checks they meet
  ([docs/flows/onboarding.md](flows/onboarding.md)).
- **Limits of your own.** The demo's caps are not product limits. The
  product's limits are in `src/domain/transfers/limits.ts`,
  `src/domain/orders/limits.ts` and `src/domain/conversions`.
- **A paid plan,** for commercial use and for a cron that can run the
  tick itself ([below](#the-tick-has-to-keep-its-times)).
- **Secrets you can rotate.** See
  [the runbook](runbooks/secret-rotation.md): with real people, rotate
  `AUTH_SECRET` with versions, so their authenticators keep working.
- **Backups and restores** of the database, which a demo that resets
  every night does not need.
- **The ledger store,** if it is not to be Postgres. It is chosen before the
  first start and never changes. TigerBeetle needs a cluster on a private
  network, a few processes that run for long, so not this platform, a
  schedule that runs background work every minute or so, and more
  ([before you start on it](ledger-tigerbeetle.md#before-you-start-on-it)).
  `/api/health` then has `"ledger":"ok"` as well, and a 503 with
  `"ledger":"unreachable"` when TigerBeetle does not answer. Point an uptime
  check at it, but nothing that takes a process out of service: every process
  gets that answer at once.
- **No proxy in front without a plan for addresses.** With a CDN or
  another proxy in front of the platform, the platform takes the proxy
  for the client, and every limit per address counts the proxy's few
  addresses for everyone behind it.

## The tick has to keep its times

`/api/cron/tick` is one run of background work. It moves on what no request
was there for: a retry whose wait is over, a deposit nobody is watching, a
statement of the bank. How late money can be in a quiet hour is how far apart
two ticks are.

**GitHub's schedule does not keep its times.** It starts a scheduled workflow
when it has room, and says so. `tick.yml` asks for a run every 15 minutes. On
the public demo it came 54 times in 18 days of December 2026, where about
1,700 were due. Half of the gaps were longer than six and a half hours, and
one was 20. That is enough for a demo, where the requests of a visitor do the
work, and not for a product.

Any scheduler will do that can send a `POST` with a bearer token and keeps its
times:

- **The platform's own.** On a plan whose cron runs as often as you need, add
  the tick to `vercel.json`, let the route answer `GET` as the daily one does,
  and delete `tick.yml`.
- **A scheduler of a cloud** you already use, or a cron service. Give it the
  `CRON_SECRET`, a time limit above a minute, and no retry: the next tick comes
  anyway.
- **A process of your own** that calls `runBackgroundWork` in a loop, on a
  platform that has processes ([ADR 0007](adr/0007-background-work-on-serverless.md)).
  Pass `isScheduled: true`, or the app takes the schedule for dead.

Every minute is a good interval for a product, and every 15 minutes the most.
Set `SCHEDULE_LATE_AFTER_MINUTES` to three times what you choose, and to 5 at the
least. Somebody is then told when it stops ([docs/alerts.md](alerts.md)).
