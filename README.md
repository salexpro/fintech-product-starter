# Fintech Product Starter

A Next.js starter for fintech products, with money movement, compliance
and security worked out from the first commit.

> **Work in progress:** being rebuilt into a fintech product starter.
> Version 0.3 added sign-in, roles, step-up and a typed API. Version
> 0.4 added the product flows on a foundation of customers, balances,
> eligibility, providers behind ports and background work: onboarding
> with identity checks, deposits and withdrawals, screening holds,
> share orders and conversion between dollars and ACUSD. Version 0.5
> adds the ops console, where staff work what those flows leave for a
> person.

## What works today

**Flows**

- **Onboarding with identity checks.** A new customer answers a few
  questions, each a choice from a list, and finishes a check with the
  identity provider. They are shown one of nine plain statuses, and the
  page updates by itself while someone else has the next step. An
  approval verifies the customer in the same transaction, and staff
  decide what the provider cannot. With the mock provider, the check is
  a sandbox page where the visitor picks the outcome.
  [docs/flows/onboarding.md](docs/flows/onboarding.md)
- **Deposits and withdrawals.** Dollars in from a linked bank account
  and out to one, through the outbox, a status sweeper and a mock bank
  that takes time and can send money back. A withdrawal locks its
  amount in the request, asks for a fresh code, and waits in review
  when screening holds it. A bank that stays down parks the transfer
  for a person, and nothing is shown as done before the ledger says so.
  ACUSD goes to an address on the customer's list, which can be used
  only once a cool-off after adding it has passed.
  [Deposit](docs/flows/deposit.md),
  [withdrawal](docs/flows/withdrawal.md),
  [ADR 0012](docs/adr/0012-no-optimistic-ui-for-money.md)
- **Screening holds.** A movement that a check flags waits for a
  person in ops. The screening provider checks every movement, and
  house rules, such as a review limit, add reasons to hold. Ops reviews
  a hold at `/ops/holds` and releases it, behind step-up, or rejects it
  with a reason from a fixed list. Nobody sees or decides a hold about
  their own money, and the customer is told only that the request is in
  review.
  [docs/flows/screening-holds.md](docs/flows/screening-holds.md)

**Ops console**

- **One place for staff.** `/ops` opens on what waits for a person:
  identity reviews, holds, parked transfers, dead events, and stuck
  orders and conversions, each counted as its list counts it. The nav
  shows each screen only to the roles that read it, and works on a
  phone. [docs/ops.md](docs/ops.md)
- **Queues and records.** Identity reviews, holds, transfers, orders
  and conversions each have a list, with its filters and page in the
  URL, and a page per record with its facts, moves, journals, outbox
  events and audit trail. Nobody sees their own records there.
- **Actions behind a gate.** Deciding a review or a hold, resolving a
  parked transfer, cancelling an order at the broker, polling a
  conversion again and requeueing a dead event each go through one pure
  function, on the server to refuse and on the screen to show the
  button disabled with its reason. Each asks to confirm, most ask why
  from a fixed list, and the riskier ones ask for a fresh code. A hold
  is released on its code alone.
- **Background work, the ledger and the audit log.** The outbox screen
  shows how background work stands, with the emergency stop and the
  pause of each type. The ledger screen says whether the ledger
  balances, and the audit log shows who did what, with a filter for
  each thing a row says.
  [Runbook](docs/runbooks/stuck-background-work.md)

**Auth and API**

- **Sign-in behind an adapter.** Email, password and an authenticator
  app, on Better Auth by default, with users and sessions in Postgres.
  The app only knows an `AuthAdapter` interface. Auth0 and Clerk have
  stubs with their claim mapping written and tested.
  [ADR 0008](docs/adr/0008-auth-behind-an-adapter.md)
- **Step-up.** Sensitive actions ask for a fresh code, even when you
  are signed in. Passing the check stores a grant on the server for one
  scope and one session. A single-use grant is spent in the transaction
  of the write it unlocks, and the browser never holds a token.
  [docs/step-up.md](docs/step-up.md)
- **Roles and permissions.** Four roles and a permission matrix as plain
  data. The server checks the permission on every route, and a test
  calls every route as every role.
- **One contract per route.** A route declares its schemas, permission,
  step-up scope, idempotency and rate limit. `defineRoute` enforces them
  in one order, and a test fails for a route without a contract.
  [docs/api.md](docs/api.md)
- **OpenAPI and a typed client.** The API document, the client types
  and the list of step-up routes are generated from the contracts and
  committed. CI fails when they fall behind.
  [ADR 0010](docs/adr/0010-openapi-from-zod-contracts.md)
- **Errors with stable codes.** Every error is a problem document
  (RFC 9457) with a `code` for programs, a message for people and field
  errors for forms.
- **Rate limits in Postgres.** Requests are counted per caller and
  operation, so every instance of the app shares the count.
- **Security components.** `OTPInput`, `StepUpDialog` and
  `StepUpButton`, with stories for every state.

**Foundation for the flows**

- **Customers.** A customer record and a ledger account are opened in
  the transaction that grants the customer role. Staff sign in without
  one.
- **Balances.** `GET /api/v1/balances` reads what a customer holds from
  the ledger: available, pending and locked, per asset, as decimal
  strings. The overview page shows them, and never a number the server
  did not send.
- **Eligibility.** One pure function says what a customer may do
  (deposit, withdraw, trade, convert) and, if not, why, as a stable
  code. The same rules guard every write, answer
  `GET /api/v1/me/capabilities`, and let the interface show a disabled
  button with its reason.
- **State machines and a transitions log.** A flow declares its states
  and moves as data. Every move is a row in a table that rejects
  `UPDATE` and `DELETE`. A flow turns those rows into a timeline in its
  own words, and the kit's `Timeline` draws it.
- **Screening behind a seam.** A flow that moves money asks one
  function whether it may go ahead, and gets back clear or a hold. The
  module that keeps holds answers through one outbox event per hold,
  stored once however often the decision is sent. Neither imports the
  other.
- **Rows that people act on carry a version.** A write says which
  version it was decided on, and one decided on an old copy is refused
  with `STALE_RECORD` instead of landing on a row that has moved.
  [docs/api.md](docs/api.md)
- **Providers behind ports.** Identity checks, screening, bank rails,
  custody, the issuer, the broker and market data each sit behind an
  interface, with a deterministic mock as the default. A setting per
  kind picks the adapter, and an unknown name stops the boot. A mock
  keeps state, takes time to settle and can be asked for the rare
  cases, so pending and failed states are real from the first flow.
  [docs/providers](docs/providers/README.md),
  [ADR 0011](docs/adr/0011-mock-providers-by-default.md)
- **Background work without a worker.** One run drains the outbox and
  then the sweepers that ask providers for a status again. It is
  started after a write, by a scheduled tick and by a daily job, behind
  a cron secret, and one switch stops all of it.
  [ADR 0007](docs/adr/0007-background-work-on-serverless.md)

**Trading**

- **Buying and selling shares.** Market and limit orders on made-up
  instruments, with prices from a simulated walk that every instance
  works out the same. An order locks what it could spend, is handed to
  the broker in the background and stays open until a fill is posted
  to the ledger. A cancel waits for the broker, which may fill first.
  [docs/flows/orders.md](docs/flows/orders.md)
- **Converting dollars and ACUSD.** One to one, in whole cents. The
  money stays locked until the issuer accepts. A mint's ACUSD then
  shows as pending until the chain confirms it. A burn's ACUSD stays
  locked until the chain confirms, and the dollars arrive then. A
  failure undoes every step.
  [docs/flows/conversion.md](docs/flows/conversion.md)

**Money core**

- **Exact money.** Amounts are `bigint` minor units from the form field
  to the database, with one rounding rule for trades.
  [ADR 0003](docs/adr/0003-money-as-bigint.md)
- **Double-entry ledger.** Every balance change is a balanced journal.
  Postgres itself keeps customer balances at or above zero and rejects
  edits to posted entries. [docs/ledger.md](docs/ledger.md)
- **The ledger store, chosen at the start.** Which database holds the
  ledger is decided once, when the app starts, for every flow. The
  ledger is in Postgres, the only store this version ships; the docs say
  when TigerBeetle is the better choice and what that choice needs. A later version makes it a
  setting. [ADR 0013](docs/adr/0013-ledger-store.md),
  [docs/ledger-tigerbeetle.md](docs/ledger-tigerbeetle.md)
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
  Postgres, an API drift check and a production build on every change.
- Supply-chain guards: new package versions wait 7 days and install
  scripts need approval.
- A leak scan checks every commit, tag, file, path and ref name a push
  would publish against a private denylist, and asks for a review of
  each new binary. It runs before every push, and again in CI, which can
  only report what is already public. It cannot read text inside
  compressed images or documents, or stop a push made with
  `--no-verify`. See `scripts/leak-scan.mjs` for what it reads and
  what it misses.

### What you can try

Run it locally (see the quickstart), then:

1. Sign in at `/sign-in` as one of the demo users below.
2. Open `/app/settings/security` and press **Sign out other sessions**.
   The request is refused with `STEP_UP_REQUIRED`, a dialog asks for
   your authenticator code, and the same request goes out again.
3. As Sam Patel, set up an authenticator app first: scan the QR code or
   type the key.
4. As Morgan Diaz, open `/ops/users` and change a role. It asks for a
   code before anything is sent, and the change lands in the audit log.
5. As Sam Patel, open `/app/onboarding`, answer the questions and send
   them. Finish the sandbox identity check by picking an outcome, and
   watch the page move on by itself. Pick "Approve" and Sam can move
   money. A withdrawal also asks for a code from the authenticator app
   of step 3.

As Jordan Lee, `/app` shows your balances. They are empty until money
comes in through a deposit (below). To skip the wait, give a persona a
balance by hand:

```bash
pnpm persona:fund jordan 250.00        # 250 dollars, settled
pnpm persona:fund jordan 50 ACUSD      # 50 ACUSD, minted from 50 dollars
```

This posts ledger entries with no transfer behind them: no transfer
row, no screening and no provider. It is for a local database only, and
refuses to run in production. As Morgan Diaz, `/app` says that a member
of staff has no customer account.

As Jordan Lee, `/app/transfers` has Deposit and Withdraw. A deposit
shows as pending, then as available about 20 seconds later. Amounts
with certain cents take the rare paths, such as `120.13` for a deposit
the bank sends back ([the table](docs/providers/rails.md#magic-amounts)).

With dollars in, the other flows open up:

- **Convert.** `/app/convert` turns dollars into ACUSD and back. Dollars
  to ACUSD shows the ACUSD as pending until the mock chain confirms it.
  ACUSD to dollars keeps the ACUSD locked until then, and the dollars
  arrive at the confirmation.
- **Trade.** `/app/trade` lists the made-up instruments. An order locks
  what it could spend and fills a few seconds later at `/app/orders`.
- **Send ACUSD, and see it held.** The seed gives Jordan two addresses
  that need no cool-off. A send to "Demo wallet" goes out. A send to
  "Watched wallet" is on the mock's watch list, so screening holds it
  and Jordan sees it in review. A dollar withdrawal whose cents end in
  66 is held the same way.
- **Decide an identity review.** As Sam Patel, apply at
  `/app/onboarding` and pick "Send to a reviewer" in the check. As Riley
  Chen, `/ops` counts it, and `/ops/kyc` lists it. Approve, and Sam can
  move money.
- **Decide a hold.** As Riley Chen, `/ops/holds` lists what is held.
  Release asks for a code first and the send goes out. Reject, with a
  reason from the list, and the money comes back to Jordan.
- **Resolve a parked transfer.** A deposit whose cents end in 17 finds
  the bank down on every try, and is parked after the last one, an hour
  or two later. As Morgan Diaz, `/ops/transfers` lists it under Parked.
  Its page says why and offers the ways out, each with a reason from
  the list and a code. [docs/ops.md](docs/ops.md#transfers)
- **Read orders and conversions in ops.** `/ops/orders` and
  `/ops/conversions` list Jordan's orders and conversions, with their
  fills, journals and events. Their Stuck view is what the sweepers left
  for a person, and is empty until a broker or issuer stays silent for
  days. [docs/ops.md](docs/ops.md#orders)
- **Look after background work.** As Morgan Diaz, `/ops/outbox` shows
  how the outbox stands, dead events first. Turn on the emergency stop:
  it says what stops, asks why and for a code, and every console page
  says it is on until it is off again. `/ops/ledger` says whether the
  ledger balances, and `/ops/audit` shows the change you just made.

### Demo users

`pnpm db:seed` adds five made-up people, one for each kind of user.
They share one public password, which the seed prints.

| Person      | Email                     | Role         | Identity     | Authenticator                  |
| ----------- | ------------------------- | ------------ | ------------ | ------------------------------ |
| Jordan Lee  | `jordan.lee@example.org`  | Customer     | Verified     | `pnpm persona:code jordan`     |
| Sam Patel   | `sam.patel@example.org`   | Customer     | Not verified | None yet. Set one up to try it |
| Riley Chen  | `riley.chen@example.org`  | Ops reviewer |              | `pnpm persona:code riley`      |
| Morgan Diaz | `morgan.diaz@example.org` | Ops admin    |              | `pnpm persona:code morgan`     |
| Avery Kim   | `avery.kim@example.org`   | Auditor      |              | `pnpm persona:code avery`      |

`pnpm persona:code` prints the code that person's authenticator app
would show right now. Their credentials are public, so the seed leaves
them out in production unless it is run with `--personas`.

Jordan Lee starts with a verified identity and can move money. Sam
Patel starts without one, and is the persona who walks through
onboarding. Staff have no customer record, so there is nothing to
verify. The seed verifies once and never takes a verification away, so
one you earn by hand as Sam survives a re-seed.

### Without a database

`DATABASE_URL` is optional. The marketing pages build and run without
one, and the public deployment of this repo runs that way for now. On a
deployment without a database:

- `/sign-in`, `/app` and `/ops` show a page that says the area is not
  set up.
- API routes that need the database answer 503 with the code
  `DATABASE_NOT_CONFIGURED`. `/api/health` answers 200 and reports
  `not_configured`.
- The routes under `/api/cron` answer 503 too, and run nothing.

In production, a database without an `AUTH_SECRET` is refused at boot.

## Quickstart

You need Node 24, pnpm 10 (`corepack enable` sets up the pinned pnpm) and
Docker for the database.

```bash
pnpm i
docker compose up -d   # Postgres 17 on localhost:5432
pnpm db:migrate        # create the tables
pnpm db:seed           # reference data and the five demo users
pnpm dev
```

Open http://localhost:3000, or http://localhost:3000/sign-in to sign in
as a demo user. Copy `.env.example` to `.env.local` to change settings.
The defaults work for local development: without a `DATABASE_URL`,
development uses the database that `docker compose` starts, and without
an `AUTH_SECRET` it signs sessions with a public development value.

Sign-in refuses requests from an origin it does not expect. In
development that includes any port on this machine, so the app also
works when Next.js moves to another port. In production it is the one
address in `NEXT_PUBLIC_SITE_URL`.

Stop the database with `docker compose down`. Add `-v` to delete its
data.

### Choose the ledger store first

Which database holds the ledger is decided once, when the app starts,
and holds for every flow. Moving a live ledger later means changing
every flow at once and importing its history. The ledger is in
Postgres, the better fit for a small team at modest volume. If moving
money at high volume is the product, read [ADR 0013](docs/adr/0013-ledger-store.md) before you
build on it: it says when TigerBeetle is the better choice, and
[docs/ledger-tigerbeetle.md](docs/ledger-tigerbeetle.md) says what that
choice needs. A later version makes the store a setting.

### Background work, locally

Outbox events and flows that wait for a provider are moved along by a
run of background work. A request that writes starts one by itself. To
start one by hand, set `CRON_SECRET` in `.env.local` (16 characters or
more) and call the tick:

```bash
curl --request POST \
  --header "Authorization: Bearer $CRON_SECRET" \
  http://localhost:3000/api/cron/tick
```

It answers with what it did, as counts. In a deployment, a workflow
calls the tick every 15 minutes and the platform's cron calls
`/api/cron/daily` once a day. See
[ADR 0007](docs/adr/0007-background-work-on-serverless.md) and
[the runbook](docs/runbooks/stuck-background-work.md).

## Tests

```bash
pnpm test               # unit and component tests, no database
pnpm test:integration   # against a real Postgres 17, needs Docker
pnpm check              # lint, types, API drift and both of the above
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

For this version they also show that 12 requests racing for one
single-use step-up grant produce one write, that a write which fails
does not spend its grant, that an authenticator code cannot be used
twice, and what every role gets from every route. Sessions in these
tests are real: users sign in through the auth endpoints.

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
| `pnpm check`            | Lint, types, API drift and every test, as CI does    |
| `pnpm db:generate`      | Writes a migration from changes to the schema        |
| `pnpm db:migrate`       | Applies migrations that have not run yet             |
| `pnpm db:seed`          | Writes reference data and demo users. Safe to rerun  |
| `pnpm db:studio`        | Opens Drizzle Studio on the database                 |
| `pnpm persona:code`     | Prints a demo user's current authenticator code      |
| `pnpm persona:fund`     | Gives a demo customer a balance. Local use only      |
| `pnpm api:generate`     | Writes the OpenAPI document and the client types     |
| `pnpm api:check`        | Fails when those files do not match the contracts    |
| `pnpm format`           | Formats the code with Prettier                       |
| `pnpm check:build`      | Checks that static pages hold their content in HTML  |
| `pnpm leak-scan`        | Checks HEAD's history against a private denylist     |
| `pnpm analyze`          | Opens the production bundle analyzer                 |

## Layout

- `src/app`: the Next.js app. Marketing pages sit in `(marketing)`,
  sign-in in `(auth)`, the customer's side in `(customer)/app`, the ops
  console in `(ops)/ops` and the API in `api`.
- `src/domain`: the rules, as pure TypeScript: money, ledger, audit,
  outbox, idempotency, roles and permissions, the step-up policy,
  customers, eligibility and the state machine helper. It imports
  nothing but itself and zod, so it can move to another service
  unchanged.
- `src/server`: code that runs on the server only: environment, the
  database (schema, migrations, seed), the ledger, audit, outbox and
  idempotency stores, auth behind its adapter (`auth`), the route
  builder with its contracts (`http`), customers, the transitions log,
  the provider registry (`providers`) and background work (`work`).
- `src/lib`: code that may run in the browser: the typed API client,
  its error and query policy, and the step-up flow. It never imports
  `src/server`.
- `src/components`: the app's own components, built from the UI kit.
- `openapi`: the API document, generated from the contracts.
- `packages/design-tokens`: colour, type, radius, shadow and motion
  tokens for Tailwind CSS v4, with light and dark themes.
- `packages/ui`: the component kit, one folder per component with its
  stories. See its [README](packages/ui/README.md) for the conventions.
- `docs`: the guides and the decision records.

ESLint and a unit test enforce the import rules between `src/domain`,
`src/lib` and `src/server`, and keep the auth provider's packages inside
`src/server/auth`.

## Docs

- [The API](docs/api.md): what a request goes through, how errors look
  and how to add a route.
- [Step-up](docs/step-up.md): the flow from the click to the write, on
  the server and in the browser.
- [The ledger](docs/ledger.md): accounts, buckets, the journal each flow
  posts, and the rules the database enforces.
- [Choosing TigerBeetle for the ledger](docs/ledger-tigerbeetle.md): a
  choice made when the app starts. How the model maps, how two
  databases stay consistent, and what
  TigerBeetle needs to run.
- [Providers](docs/providers/README.md): how a kind of outside service
  is wired behind a port, how mocks behave and how to add a real
  adapter. [Market data](docs/providers/market-data.md),
  [the broker](docs/providers/broker.md) and
  [the issuer](docs/providers/issuer.md) have pages of their own.
- Flows: [deposit](docs/flows/deposit.md) and
  [withdrawal](docs/flows/withdrawal.md), with the bank behind them in
  [rails](docs/providers/rails.md) and sends on chain in
  [custody](docs/providers/custody.md).
- [Onboarding](docs/flows/onboarding.md): the states of an identity
  application, what a person is shown, and what a real product has to
  collect and protect. Its provider:
  [identity checks](docs/providers/kyc.md).
- [Screening holds](docs/flows/screening-holds.md): how a flagged
  movement waits for a person, who may decide it, and what the
  customer sees. The mock behind it is in
  [providers/screening.md](docs/providers/screening.md).
- [Orders](docs/flows/orders.md): the states of an order, what it sets
  aside, how it moves along and the routes.
- [Conversion](docs/flows/conversion.md): dollars to ACUSD and back,
  the four ledger steps and why two of them are posted together.
- [The ops console](docs/ops.md): who can do what, every route, how a
  gate and an action work, how to add a screen, and each area.
- [Runbook: background work is stuck](docs/runbooks/stuck-background-work.md):
  the console first, then reading the counts, the emergency stop,
  requeueing a dead event, and stuck orders, conversions and
  transfers.
- Auth providers: [Better Auth](docs/auth/better-auth.md),
  [Auth0](docs/auth/auth0.md) and [Clerk](docs/auth/clerk.md).
- Decision records:
  - [0001: One app with a pure domain](docs/adr/0001-one-app-with-a-pure-domain.md)
  - [0002: Postgres through Drizzle and node-postgres](docs/adr/0002-drizzle-and-postgres.md)
  - [0003: Money is a bigint count of minor units](docs/adr/0003-money-as-bigint.md)
  - [0004: A double-entry ledger with balance buckets](docs/adr/0004-ledger-buckets.md)
  - [0005: Idempotency in four layers](docs/adr/0005-four-layer-idempotency.md)
  - [0006: A transactional outbox in Postgres](docs/adr/0006-postgres-outbox.md)
  - [0007: Background work without a worker process](docs/adr/0007-background-work-on-serverless.md)
  - [0008: Auth behind an adapter, with Better Auth as the default](docs/adr/0008-auth-behind-an-adapter.md)
  - [0009: Step-up grants are kept on the server](docs/adr/0009-step-up-grants-on-the-server.md)
  - [0010: OpenAPI from zod contracts, with a drift gate](docs/adr/0010-openapi-from-zod-contracts.md)
  - [0011: Mock providers by default](docs/adr/0011-mock-providers-by-default.md)
  - [0012: No optimistic UI for money](docs/adr/0012-no-optimistic-ui-for-money.md)
  - [0013: The ledger store is chosen when the app starts](docs/adr/0013-ledger-store.md)

## License

[MIT](LICENSE)
