# Demo mode

Demo mode turns a deployment into the public demo: simulated money and
market data, five made-up people to sign in as, and a database that
starts fresh every night. It is one setting, `DEMO_MODE`, and it is off
unless you turn it on.

Everything that exists only for the demo asks one function,
`demoMode()` in `src/server/demo/mode.ts`, and does nothing when it is
off: a demo route answers 404, a demo script refuses, and the banner
renders nothing. `GET /api/version` says whether a deployment is the
demo, in its `demo` field.

While demo mode is on, every page starts with one line: "Simulated
money and market data. Resets nightly." It sits above the page's own
header, is in the HTML from the first paint, and cannot be dismissed
(`src/components/demo/DemoBanner.tsx`).

## The setting

`DEMO_MODE` is `on` or `off`, and `off` when unset. Any other value
stops the boot.

Set it for the build as well as for the running app. Static pages, such
as the landing page, are prerendered with the banner or without it, so
a build made with demo mode off serves them without one.

## What it needs

The demo is open to anyone, so it runs on simulated providers and the
demo people only. With demo mode on:

- Every provider setting is `mock`, the default: `KYC_PROVIDER`,
  `SCREENING_PROVIDER`, `RAILS_PROVIDER`, `CUSTODY_PROVIDER`,
  `ISSUER_PROVIDER`, `BROKER_PROVIDER` and `MARKET_DATA_PROVIDER`.
- `AUTH_PROVIDER` is `better-auth`, the default.
- `AUTH_SIGN_UP_ENABLED` is `false`, the default.
- `DATABASE_URL` is set, to the demo's own database. Demo mode never
  falls back to the local database, in development either.
- `CRON_SECRET` is set: background work and the nightly reset need it.
- `AUTH_SECRET` is set, to the deployment's own value and not the
  public development one, in every environment. It encrypts the demo
  people's authenticator secrets: a script that wrote them with another
  would lock them out of the deployment.

In production the demo also needs what any deployment with a database
needs: `NEXT_PUBLIC_SITE_URL`, the one address sign-in accepts requests
from.

## When it refuses to start

`validateEnv` in `src/server/env.ts` checks the list above at boot
(`demoModeProblems`). When a setting is wrong, the app stops before it
serves a request and says which settings to change, all of them at
once and never with their values:

```text
Refusing to start in demo mode: AUTH_SIGN_UP_ENABLED is on. Turn it off: visitors use the demo people. CRON_SECRET is not set. Set one: background work and the nightly reset need it.
```

`pnpm demo:seed` and `pnpm demo:reset` make the same check before they
touch the database.

## The personas

The five demo people are plain data in `src/domain/demo/personas.ts`:
who they are, their roles, and what a visitor finds as each of them.
That file is safe to show in the browser. Their password and
authenticator secrets are public on purpose and still stay on the
server, in `src/server/demo/credentials.ts`. A build fails if a client
component imports that file, ESLint refuses the import from `src/lib`
and `src/domain`, and a test checks that no module that runs in the
browser reaches `src/server` at all.

## The demo database

`pnpm demo:seed` sets up the demo's database: the reference data, the
five personas, and the row in `demo_meta` that makes it the demo's. It
runs in demo mode only, and is safe to run again.

A database becomes the demo's only while it holds nobody but the
personas, because a demo database is emptied every night.
`markDemoDatabase` checks `auth_user`, `customers` and `user_roles`
(`othersInDatabase`), since with a hosted identity provider the users
live elsewhere and only the last two know them. It locks the three
tables against writes from the check to the end of its transaction, and
refuses with `OtherPeopleInDatabaseError`, naming the tables.
`pnpm demo:seed` makes the same check before it writes anything. Once
marked, a database keeps its row whoever it holds: the demo world adds
its own people after the mark.

`demo_meta` holds one row at most: the `epoch`, 1 when the database is
set up and one more after each reset, `seeded_at`, and `reset_at`,
empty until the first reset. `pnpm db:seed` never writes it. The
helpers are in `src/server/demo/meta.ts`.

**The rule:** destructive demo work, such as the nightly reset, runs
only when demo mode is on and the database has its `demo_meta` row,
both checked in the transaction that does the work. Either one alone is
not enough. A setting can be copied to the wrong deployment, and the
row is written only on purpose, by `pnpm demo:seed` in demo mode.

## The demo page

Lane A fills this in.

## The demo world and its reset

Every night the demo database is emptied and the same world is built
again, as of that moment, so the demo always looks recent and nothing a
visitor did lasts longer than a day. The world is in
`src/server/demo/world`, the reset in `src/server/demo/reset.ts`, and
what to do when a reset fails in
[the runbook](runbooks/demo-reset.md).

### Who is there

- **Jordan Lee** has a verified identity, an authenticator, the two
  linked bank accounts every demo customer has, and two saved addresses:
  "Demo wallet", and "Watched wallet", which screening holds a send to.
  He holds about $940 he can spend, 200 ACUSD, 2 ACME and 10 ORBT. His
  dollars follow the prices his two buys filled at, so they move by up
  to about $25 from one night to the next. His history:
  - deposits of $1,200.00 and $800.00, completed;
  - a deposit of $250.13 the bank sent back before it arrived. It never
    showed as completed, and never counted in his balance;
  - limit buys of 2 ACME and 10 ORBT at the top of their price band,
    which every price the market reaches meets, both filled;
  - a limit buy of 4 NOVA below any price the market reaches, open
    until it expires a day after it was placed. The platform starts the
    reset at any point in its hour, so in the last hour or so before a
    reset this order may already show as expired;
  - $200.00 converted to 200 ACUSD, confirmed;
  - a withdrawal of $150.00 to savings, completed;
  - a withdrawal of $90.17 to checking, which the bank was down for on
    every try. It is parked for a person, and he sees it as processing,
    with the amount locked.
- **Sam Patel** has a customer record and nothing else: no verified
  identity, no authenticator, no money.
- **Riley Chen, Morgan Diaz and Avery Kim** have their roles and
  authenticators, and no customer records.
- **Six made-up customers** give the ops console its work. They have no
  password and no authenticator, so nobody can sign in as them.

### What waits in the ops console

| Queue                 | Waiting | What it is                                                                                                                    |
| --------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Identity reviews      | 1       | Noor Haddad's application, which the check sent to a reviewer                                                                 |
| Holds                 | 1       | Tomas Varga's withdrawal of $640.66, which screening holds                                                                    |
| Parked transfers      | 3       | Jordan's $90.17 withdrawal; Priya Nair's deposit of $600.14, sent back after she spent it; Kofi Mensah's send of 120.17 ACUSD |
| Other stuck transfers | 1       | Ines Moreau's withdrawal of $320.00, held back by its dead event                                                              |
| Dead outbox events    | 1       | That withdrawal's `transfer.created`, which died while screening was down. Requeue it and the withdrawal goes on              |
| Stuck orders          | 1       | Elena Ruiz's limit buy of 5 NOVA, placed more than two days before and no longer asked about                                  |
| Stuck conversions     | 1       | Elena Ruiz's conversion of $250.00, submitted more than a day before and no longer asked about                                |
| Emergency stop        | Off     |                                                                                                                               |

The console's home shows these counts, and each list shows the same
records.

### How the world is built

Through the app's own functions, the ones the routes call, with a clock
the build moves on by hand: a record is created, then the clock moves
past the mock providers' delay and background work runs, as the tick
would. So the ledger balances, every record has its timeline and its
audit rows, and the mock providers hold the records the app handed
them. The mocks write into the reset's transaction, and only the build
sees its clock and that transaction (`withRouteRuntime`). Once the
build is over, the transaction refuses every query from it, so a mock
call that missed its deadline cannot write later through a connection
the pool has handed to someone else.

Most of the world happens in the few minutes before the reset. The
stuck order and the stuck conversion are placed two days and one day
before, so that by the reset they are past the age at which background
work asks about them. Two states would take hours of retries, and are
set the way the integration tests set them: the outbox's retries of the
two payouts whose provider is down for every try run out (their last
attempt then parks them for real), and Ines Moreau's event dies.

Rows the database stamps by itself, such as the steps of a timeline,
the audit log and the outbox events, carry the moment of the reset.

The build checks itself before it commits: the ledger balances, every
record is in its planned state, the outbox holds nothing unfinished but
the one dead event, and each queue holds what the table above says. A
world that comes out differently is not kept.

### The reset

`resetDemo(db, now)` does all of this in one transaction, under a lock
that makes two resets run one after the other:

1. It refuses, and changes nothing, unless demo mode is on.
2. On a database that is not marked as the demo's yet, it does the
   first build: it refuses, and changes nothing, when the database
   holds anyone who is not a persona (`othersInDatabase`), and
   otherwise marks it with `markDemoDatabase` and goes on. So a new
   deployment sets up its own database, and no secret has to leave it.
3. It refuses, and changes nothing, when the personas'
   authenticators in the database were written with another
   `AUTH_SECRET` than the one it runs with. The route is the exception:
   it runs with the deployment's own secret, the one sign-in reads, so
   it writes them again and repairs what such a script broke.
4. It empties every table of the schema but three, which it keeps:
   `demo_meta`, and the counters of what callers may still do,
   `rate_limit_buckets` and `auth_rate_limit`, so a reset hands nobody
   a fresh allowance. A table added later is emptied unless it is named
   in `KEPT_TABLES`, and a test fails for one that is in the database
   and in neither list. Sessions and temporary visitors go with the
   rest.
5. It writes the reference data, the personas and the world again.
6. After a reset, it moves the epoch on by one and sets `reset_at`. A
   first build leaves the epoch at 1.

A failure at any step rolls all of it back, and the old world stays.
The transaction holds every table while it runs, so it is bounded, for
itself alone: 15 seconds of waiting for a lock (another reset's
included: the later one then gives up and says another reset is
running), 45 seconds for one statement, 30 seconds of silence from the
client, as from a function that was frozen, and 50 seconds in all where
Postgres has `transaction_timeout`. A reset takes under a second next
to its database, whatever the database held, and makes about 2,400
round trips to it: a few seconds behind a pooler in the same region.

`POST /api/cron/demo-reset` (`runCronDemoReset`) runs it, called like
the other cron routes with `CRON_SECRET`, and `GET` does the same for
the platform's scheduler. Outside demo mode both answer 404 before
anything else. A call skips, and says so, when the world was built
less than 6 hours ago: long enough that the second call of one night
skips, and short enough that a world reset by hand during the day is
reset again the next night. `?force=true` on the `POST` resets anyway.
It answers with the status, `reset`, `built` or `skipped`, the epoch
and when the world was built.

### The schedule

The platform runs it once a night, `0 4 * * *` in `vercel.json`. Its
documentation says the free plan allows 100 cron jobs per project, each
at most once a day, started at any point within the hour it names: so
between 04:00 and 04:59 UTC. A run that fails is not retried. The reset
is a second entry there, next to the daily job, rather than a step of
the daily job: each has its own function, time limit and log, and a
failed reset does not stop the clean-up. On a deployment that is not
the demo the route answers that nightly call with 404: such a
deployment should remove the entry from `vercel.json`.

`.github/workflows/demo-reset.yml` is the fallback, at 05:30 UTC: it
calls the route, which skips when the platform's run worked. It runs
only where the repository variables `SITE_URL` and `DEMO_MODE` (`on`)
are set, which a fork does not have, and passes without calling when
the secret `CRON_SECRET` is missing. Run it by hand with "force" to
reset at once. It fails on any answer but a reset, a first build or a
skip.

### Setting up and by hand

A new demo sets itself up: deploy it with demo mode on and its own
database, migrated, then make one call to the route with `force`, or
run the fallback workflow by hand with "force". That first call marks
the database and builds the world. The runbook has the steps.

The scripts are for a local database, and a fallback:

- `pnpm demo:seed` sets up a new demo database: reference data and
  personas, the mark, then the world. On a database that has the world
  already it changes nothing and says to use `pnpm demo:reset`.
- `pnpm demo:reset` runs the same reset as the route, whatever the age
  of the world, and does a first build on a database that is not
  marked yet.

Both run in demo mode only, with the demo's settings, `AUTH_SECRET`
among them, and refuse with a sentence otherwise: when a setting is
missing or wrong, and when their `AUTH_SECRET` cannot read the
authenticators the database holds. Give them their settings on the
command line, for that one command, and never in `.env.local`.

## Guard rails

Lane C fills this in.

## End-to-end tests

Lane D fills this in.
