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

In production the demo also needs what any deployment with a database
needs: `AUTH_SECRET`, which the boot asks for, and
`NEXT_PUBLIC_SITE_URL`, the one address sign-in accepts requests from.

## When it refuses to start

`validateEnv` in `src/server/env.ts` checks the list above at boot
(`demoModeProblems`). When a setting is wrong, the app stops before it
serves a request and says which settings to change, all of them at
once and never with their values:

```text
Refusing to start in demo mode: AUTH_SIGN_UP_ENABLED is on. Turn it off: visitors use the demo people. CRON_SECRET is not set. Set one: background work and the nightly reset need it.
```

`pnpm demo:seed` makes the same check before it touches the database.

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

Lane B fills this in.

## Guard rails

Lane C fills this in.

## End-to-end tests

A browser walks through the app as the personas, against a production
build that runs as a product would: every provider a mock, sign-up
off, and demo mode off. The demo's caps and write budgets belong to
the demo, and the journeys test the product. Every amount they move
stays under those caps all the same. The smoke tests are the ones that
know about the demo. The tests are in `test/e2e`, run by Playwright in
Chromium, and set up in `playwright.config.ts`.

```bash
docker compose up -d
pnpm exec playwright install chromium   # once, and after a Playwright update
pnpm test:e2e                           # every test, about four minutes
pnpm test:smoke                         # the smoke tests only
```

`pnpm test:e2e` builds the app (`next build`), starts it
(`next start`) on port 3100, and gives it a database of its own,
`acme_e2e`, next to the one `pnpm dev` uses on the Postgres of
`docker-compose.yml`. Add `E2E_BUILD=skip` to start the last build
again without building, or pass a file or a title to run less, as in
`pnpm test:e2e held-withdrawal`. The files share that one database, so
they run one at a time: a run with more than one worker stops before
its first test.

| Setting            | What it does                                                           |
| ------------------ | ---------------------------------------------------------------------- |
| `E2E_PORT`         | The port of the app under test. 3100 unless set                        |
| `E2E_DATABASE_URL` | Its database. The name has to end in `_e2e`, because the tests drop it |
| `E2E_BUILD`        | `skip` starts the last build of `test/e2e/support/build.ts` again      |
| `E2E_BASE_URL`     | Runs only the smoke tests, against that address (below)                |

The app's own settings for the run are in `test/e2e/support/settings.ts`.
Each one is set there, defaults included, so the shell and `.env`
files cannot change what the tests run against, and a unit test
(`settings.test.ts`, in `pnpm test`) fails when the app reads a setting
the list leaves out. Its `CRON_SECRET` and `AUTH_SECRET` are made-up
values for the local test server.

With `E2E_BASE_URL` set, nothing is built, started or seeded, and the
config picks the smoke tests alone: every other test signs in, moves
money and resets a database. Should a filter on the command line pick
one of them all the same, it stops before it signs in, resets or
calls the tick, and says why.

### What they cover

Each spec file in `test/e2e/journeys` reads as what a person does and
sees:

- **Onboarding.** Sam answers the questions, finishes the identity
  check, which sends it to a reviewer, and waits. Riley approves it.
  Sam's page learns of it by itself, and Sam can deposit.
- **A deposit** shows as processing and its money as pending, then as
  completed, and only then is the money available. The test judges by
  the order of what it saw (a balance, then the transfer, read one
  after the other) and not by how fast the bank or the runner is.
- **A deposit the bank sends back** (cents ending in 13) never shows as
  completed, on the screen or in any answer the screens were sent, and
  the balance never includes it.
- **Buying shares.** A market order fills, each fill costs its shares
  times its price rounded up to the cent, and the shares and the
  dollars move by exactly the fills on the order's page.
- **Converting dollars to ACUSD** is in progress, then done, and both
  balances are right.
- **A held withdrawal** (cents ending in 66) asks Jordan for a code, is
  held by screening, and shows Jordan only that it is in review. Riley
  releases it behind a code. With nobody watching, the scheduled tick
  pays it out, and Morgan sees its postings and audit trail. Before
  each code is typed, the same request sent straight to the API without
  one is refused with `STEP_UP_REQUIRED` and changes nothing, so the
  code is the server's rule and not only the screen's.
- **Two fast clicks** on Deposit, as a double-click and as two clicks
  in the same frame, make one transfer.
- **No third party.** Every request the customer pages and the ops
  console make goes to the app's own host, and none is for analytics.
  Analytics are on for the run, and the landing page shows that the
  check would see them. One test also goes from the landing page
  through sign-in into the app within one page load, with a stand-in
  for the analytics script that sends views as the real one does, and
  no view goes out once the address has left the landing page.
- **Accessibility.** axe finds nothing on the landing page, sign-in and
  its code step, a missing page, the customer pages and the ops
  console, an order, a conversion, a hold and an identity application,
  and the dialogs that ask for a code and confirm an approval, at
  320 px and at desktop width.
- **Access.** A customer is refused the console, a reviewer the audit
  log, and an auditor reads a hold with no button to decide it. Each
  refusal is checked on the API too.

The smoke tests (`test/e2e/smoke.spec.ts`, tagged `@smoke`) only read:
the landing page, `/api/health`, `/api/version`, the sign-in page,
`robots.txt`, and on the demo, the demo page. They are safe against
production, and the landing page's analytics are not loaded, so the
check counts no visit. The demo page test is skipped while the
checkout has no `/demo` page file. Once it has one, a demo that does
not answer 200 fails it.

### How they stay independent and steady

- **A fresh database for each spec file.** The global setup builds a
  template once per run, the way a local database is built:
  `pnpm db:migrate`, then `pnpm db:seed` outside production, which adds
  the reference data and the five personas with no balances, about two
  seconds. It is not the demo world of `pnpm demo:seed`. Before the
  first test of each file, the app's database is dropped and copied
  from the template, which takes about a tenth of a second. The app
  keeps running and reconnects. So the files share one database and
  one server, and run one at a time (one worker). A journey that needs
  money deposits it first, and compares balances before and after
  rather than assume a starting amount.
- **Signing in** goes through the real form, with the persona's public
  password and the code its authenticator app would show, worked out
  as `pnpm persona:code` does. A persona signs in once per file and
  later tests reuse the session, because the form takes three tries in
  ten seconds from one client. A code is typed once, since step-up
  refuses one it has seen.
- **Background work** moves as it does in production: the kicks the app
  makes after a write and while a screen polls, and the tick route,
  `POST /api/cron/tick` with `CRON_SECRET`, where nobody is watching.
  No test reaches into the database. The mocks settle in three seconds
  for the run (`MOCK_SETTLE_SECONDS`).
- **No sleeps.** A test waits for what the screen says, with a time
  limit. The one screen that writes ages in words, the console home,
  is read with the browser's clock frozen.
- **Retries.** None locally, so a flaky test shows. One in CI, and a
  test that needed it is named in the job's summary.

### In CI

The `e2e-build` job in `.github/workflows/ci.yml` builds the app once,
with the settings of the tests (`test/e2e/support/build.ts`), next to
the build job, and packs it without its cache and source maps (about
8 MB). The `e2e` job waits for both and runs in three shards, each with
its own Postgres service and server. A shard unpacks the build and
starts it with `E2E_BUILD=skip`, and installs the Chromium build that
the pinned Playwright names, kept in the Actions cache by that
version. When a shard fails it keeps the HTML report, the traces and
the screenshots as an artifact for 14 days.

Locally the three shards take about 100, 100 and 35 seconds of tests,
and one job would take about 235. Each shard also sets itself up
(install, Postgres, the browser's system libraries) before its tests,
so three shards cost about two more minutes of runner time than one
job and finish about two minutes sooner.

After a push to `main`, `.github/workflows/smoke.yml` waits until
`/api/version` on production names that commit, giving up after 15
minutes, and then runs the smoke tests against it. The address is the
repository variable `SITE_URL`, the one the tick workflow uses, or the
demo's address when it is unset. In a fork it does nothing.

### Adding a journey

Put a spec file in `test/e2e/journeys` and import `test` and `expect`
from `test/e2e/support/test.ts`, which resets the database for the
file and gives each test `signedIn(persona)` and `tick()`. The steps
that several journeys take, such as a deposit, are in
`test/e2e/support/flows.ts`, and amounts read off the screen are
compared as exact numbers with `units` in `test/e2e/support/money.ts`.
Find elements by their role and name, as a person or a screen reader
would.
