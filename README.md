# Fintech Product Starter

A Next.js starter for a money product: a double-entry ledger, idempotent
writes, compliance holds, step-up checks and an ops console, on
simulated providers until you plug in real ones.

[![Three screens of the demo. The customer sees a withdrawal in review, a reviewer releases it, and the record shows its ledger postings.](docs/images/held-withdrawal.jpg)](https://fintech-starter.salex.pro)

**[Try the demo](https://fintech-starter.salex.pro/demo).** One click, and
you are in it as a customer or as staff. Money and market data are
simulated, and it starts fresh every night. The story in the picture is
also a
[short film](https://fintech-starter.salex.pro/film/held-withdrawal.mp4).

Built by [Alex](https://salex.pro), a full-stack product engineer. The
demo's landing page says
[how to work together](https://fintech-starter.salex.pro/#author).

## Got ten minutes? Check these five files

In this order they show how the rest is made.

1. [`0002_ledger_guards.sql`](src/server/db/migrations/0002_ledger_guards.sql):
   what Postgres itself refuses, whatever the code above it does.
2. [`transfers/create.ts`](src/server/transfers/create.ts): a transfer, the
   money set aside for it, its audit row and the event that starts the
   rest, all in one transaction. No provider is called in it.
3. [`outbox/drain.ts`](src/server/outbox/drain.ts): how many workers share
   that work without doing any of it twice, and what happens when one of
   them dies halfway.
4. [`alerts/quiet.ts`](src/domain/alerts/quiet.ts): how the app notices that
   payments have stopped, when nothing has failed.
5. [`ledger-store.ts`](test/contracts/ledger-store.ts): one list of tests
   that both ledgers have to pass, Postgres and TigerBeetle. Replays,
   races, and a random run against a model.

Then [the patterns](docs/patterns.md): all of them in one table, each with
why it matters, its code and its page.

## What is in it

- **For customers:** sign-up with identity checks, for a person or a
  business. Bank deposits and withdrawals, a stablecoin to convert and to
  send, and share orders. Passkeys, to sign in and for each payment, and a
  way back in after a lost phone.
- **For staff:** queues for what a person has to decide, a second person's
  approval for large actions, a page per customer with a way to freeze the
  account, the bank's statements against the ledger, alerts, roles and an
  audit log.
- **For other systems:** signed webhooks, scoped API keys, a partner API
  that reads, and an OpenAPI document with a typed client.
- **For whoever builds on it:** a UI kit with its
  [Storybook](https://ui.fintech-starter.salex.pro), a page of docs per
  flow, runbooks, and a record of each decision.

## What it solves

- **A double submit** moves the money once: a key on every money write, a
  unique index behind it, and a ledger that posts each journal once.
  [How](docs/adr/0005-four-layer-idempotency.md)
- **A balance below zero** is refused by Postgres itself, even from a
  query typed by hand. [How](docs/ledger.md#invariants)
- **A withdrawal that looks wrong** waits for a person with its money
  locked, and the customer is told only that it is in review.
  [How](docs/flows/screening-holds.md)
- **A send with nobody named** waits until the provider on the other side
  has taken the names of both. This is part of the Travel Rule, not all of
  it. [How](docs/flows/travel-rule.md)
- **A stolen session** cannot take money out. Each withdrawal asks for a
  fresh code or a passkey, and a code sends that amount to that payee and
  nothing else. [How](docs/step-up.md)
- **An account that is emptied in small parts.** What leaves is limited over
  24 hours and over 30 days, and a deposit cannot leave while the bank can
  still take it back. Twenty requests at once do not slip past.
  [How](docs/limits.md)
- **An account that is taken over** is frozen by one person with one press.
  Nothing leaves after that, whatever was on its way, and it takes two people
  to let it go on. [How](docs/flows/account-freeze.md)
- **A thief who comes in as the owner who forgot.** A backup code or a link
  to a new password opens the account and not the money: for 24 hours nothing
  leaves, and the owner gets a mail. Asking for a link does not tell who has an
  account. [How](docs/auth/recovery.md)
- **Payments that stop, and nobody notices.** The app knows what is usual
  at this hour and writes to your team's chat, also when the queue that
  carries everything else is stopped. [How](docs/alerts.md)
- **A stuck job** is retried, then shown to a person, with an emergency
  stop and a runbook. [How](docs/runbooks/stuck-background-work.md)
- **Staff acting on their own records** cannot see them: lists leave them
  out, and a page about one answers 404.
  [How](docs/ops.md#what-every-screen-shares)
- **An API that drifts from its contract** fails CI. The routes, the
  OpenAPI document and the typed client come from the same contracts.
  [How](docs/adr/0010-openapi-from-zod-contracts.md)
- **Being tied to one vendor.** The bank, identity checks, custody, the
  broker and eight more sit behind ports with a mock each, and sign-in
  behind an adapter. [How](docs/providers/README.md)
- **Another system that has to know.** Webhooks are signed, retried and
  sent only to public addresses, and a system that missed some can catch
  up. [How](docs/integrations.md)

## A three-minute tour

Press **Start the tour** on the
[demo](https://fintech-starter.salex.pro/demo). A bar at the top says what
to press, signs you in as the next person and opens your own payment.

1. **A check stops a payment.** You are Jordan, a customer, and send 25.00
   ACUSD to "Watched wallet". Jordan reads that it is in review, and no more.
2. **A person decides.** You are Riley, staff. See why it was stopped, say
   why it may go, and press **Release**.
3. **The other side is told who is paying.** The wallet is an account at an
   exchange, so the send waits until the exchange has taken the names.
4. **The books show it.** The money is set aside, then gone, in the postings
   of your payment.

After it, look around as anyone else. Morgan has the day on which the bank
and the ledger differ, and approves what takes two people. **Start as a
business** applies for a company.

## How it is built

```mermaid
flowchart TB
    browser["Browser<br/>src/lib: typed client, idempotency keys, step-up prompt"]
    schedulers["Schedulers<br/>platform cron, tick workflow"]

    subgraph app ["One Next.js app, one deploy"]
        pages["Pages<br/>landing, /app, /ops, /demo"]
        routes["API routes<br/>defineRoute(contract)"]
        cron["Cron routes<br/>/api/cron"]
        server["src/server<br/>auth, ledger, audit, idempotency,<br/>transfers, orders, conversions, holds,<br/>Travel Rule, ops"]
        work["Background work<br/>outbox drain, sweepers"]
        domain["src/domain<br/>pure rules: money, ledger templates,<br/>state machines, gates, step-up policy"]
        ports["Provider ports<br/>kyc, kyb, screening, rails, custody,<br/>issuer, broker, market data,<br/>bank statements, Travel Rule,<br/>alerts, mail"]
    end

    subgraph db ["Postgres"]
        tables[("Records, ledger, audit log,<br/>grants, idempotency records")]
        outbox[("Outbox events")]
    end

    mocks["Mock adapters<br/>the default"]
    real["Your adapters"]

    browser --> pages
    browser --> routes
    schedulers --> cron
    pages --> server
    routes --> server
    routes -->|after the response| work
    cron --> work
    server --> domain
    work --> domain
    server --> tables
    server -->|same transaction| outbox
    work -->|claims and handles| outbox
    work --> tables
    server --> ports
    work --> ports
    ports --> mocks
    ports -.-> real
```

- **One app.** Pages, routes and background work ship together. The
  rules are kept apart from the framework instead of split into
  services ([ADR 0001](docs/adr/0001-one-app-with-a-pure-domain.md)).
- **`src/domain` is pure TypeScript**: no framework, no database, no
  clock. Its functions take what they need and return a decision, so
  most rules are tested without a database or mocks, and can move to a
  service unchanged.
- **`src/server` does the reading and writing** around those rules. A
  money move commits in one Postgres transaction with its record, its
  journals, its state change, and any audit row and outbox event.
- **`src/lib` is what runs in the browser.** It never imports
  `src/server`. ESLint and a test enforce the direction of every
  import.
- **Providers sit behind ports**, and background work runs from
  requests, a scheduled tick and a daily job, with no worker process
  ([ADR 0007](docs/adr/0007-background-work-on-serverless.md)).

## Quickstart

You need Node 24, pnpm 10 (`corepack enable` sets up the pinned one) and
Docker.

```bash
pnpm i
docker compose up -d   # Postgres 17 on localhost:5432
pnpm db:migrate        # create the tables
pnpm db:seed           # reference data and the seven people; prints their password
pnpm dev
```

Open http://localhost:3000/sign-in as `jordan.lee@example.org`, a
customer, or `morgan.diaz@example.org`, staff.
`pnpm persona:code jordan` prints the code Jordan's authenticator app would
show, and `pnpm persona:fund jordan 250.00` gives Jordan some money.
[On your machine](docs/using-it.md#on-your-machine) has the rest.

## Making it yours

1. Choose the ledger store first, Postgres or TigerBeetle. Nothing here
   moves a live ledger later.
2. Rename the product: one file, the mark and three pictures.
3. Set up the checks on GitHub, which need a list of words and an address.
4. Replace the mock providers one by one, behind the same ports.
5. Keep Better Auth, or switch to Auth0 or Clerk behind the adapter.
6. Give the alerts an address, so that somebody is told.
7. Keep demo mode off, and delete what you do not need.

[Making it yours](docs/using-it.md) goes through each step.

## What every change passes

The layer rules, types, unit and component tests, database tests against a
real Postgres 17 and a TigerBeetle, journeys in a browser against the
production build, API drift and breaking changes, a leak scan, gitleaks and
CodeQL. [The table](CONTRIBUTING.md#what-each-check-stops) says what each
one stops.

## Docs

- [The patterns](docs/patterns.md): what is built, why it matters, and
  where to read it.
- How it works: [the ledger](docs/ledger.md),
  [step-up](docs/step-up.md), [the API](docs/api.md),
  [alerts](docs/alerts.md), [reconciliation](docs/reconciliation.md),
  [integrations](docs/integrations.md) and [the ops console](docs/ops.md).
- Why it is so: [a record of each decision](docs/README.md#decision-records),
  with what was turned down.
- What can go wrong: [the threat model](docs/security.md) and
  [the runbooks](docs/README.md#guides).
- [The index](docs/README.md) has every page.

## Not built yet

- A business reporting a change after approval. It cannot report new
  owners or new details, and one person signs in for it.
- The rest of the Travel Rule. The message carries both names, a
  customer number, the address and the amount. It lacks the sender's
  ledger address, postal address, document number and date of birth, and
  the institution that sends. A person's name is their sign-in name,
  checked against no document. So it meets neither Article 14(1) and (6)
  of Regulation (EU) 2023/1113 nor the US rule, and the vendor is a mock
  ([what is left out](docs/flows/travel-rule.md#what-is-left-out)).
- Inbound webhooks. Providers are polled for status, not called back.
- Webhooks and partner routes for anything but transfers, and a
  partner API that writes ([what integrations leave out](docs/integrations.md#what-it-leaves-out)).
- Email verification. An address is taken as it was given, nobody has to
  prove that it is theirs, and it cannot be changed.
- Reconciliation with the records of the custodian and the broker. Only
  the bank's statements are compared, and no correction is posted from
  there ([what it leaves out](docs/reconciliation.md#what-it-leaves-out)).
- Booking the return of a transfer the app has no bank reference for,
  such as a payout staff marked settled after the bank's answer was
  lost. The difference shows and a person can end it, and the customer's
  money is settled outside the app
  ([why](docs/reconciliation.md#a-return-nothing-can-book)).
- Linking a bank account. Every customer has the same two made-up
  accounts, and nothing has to prove yet that an account is theirs.
- Dividends, stock splits and market hours. The simulated market never
  closes. A split would have to change every quantity and price before it.
- TigerBeetle on a cluster of replicas, in the tests. They run on one. And
  a tool that imports a live ledger from Postgres: the store is chosen
  before the first journal
  ([what is not kept](docs/ledger-tigerbeetle.md#what-is-not-kept)).
- Messages to customers. They see in the app that a payment is done, held
  or sent back, and no email or push tells them. The only mail is about
  getting back into an account, and its provider is a mock.
- Tracing and metrics. There are logs with a request id, and
  [alerts](docs/alerts.md) for money that stops.
- Encryption of customer fields. Names, emails, wallet addresses and the
  owners of a business are in plain columns. A whole bank account number is
  never stored.
- Pruning of finished outbox rows.
- An enforced content security policy. It reports and does not block,
  and covers the public pages only.
- Notes and attachments on a case, and a reason for approving an
  application. A release and a rejection carry a reason from a list.
- Assigning a case to a person, and escalating it.

---

Built by Alex, full-stack product engineer, [salex.pro](https://salex.pro). MIT
licensed: see [LICENSE](LICENSE).
