# Fintech Product Starter

An open source money app to build on, in Next.js: a double-entry ledger,
bank payments, a stablecoin, share orders, identity checks and a staff
console. The vendors are simulated until you connect yours.

<a href="https://fintech-starter.salex.pro">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/held-withdrawal-dark.jpg">
    <img src="docs/images/held-withdrawal-light.jpg" alt="Three screens of the demo. The customer sees a withdrawal in review, a reviewer releases it, and the record shows its ledger postings.">
  </picture>
</a>

**[Try the demo](https://fintech-starter.salex.pro/demo).** One click, and
you are in as a customer or as staff. It starts fresh every night. The
three-minute tour follows one payment from the check that stops it to the
ledger.

Built by [Alex](https://salex.pro), a full-stack product engineer in Lisbon
who works on contract, remotely.
[How to work together](https://fintech-starter.salex.pro/#author).

## Got ten minutes? Check these five files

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

[The patterns](docs/patterns.md) has the rest in one table, each with its
code.

## What is in it

- **For customers:** sign-up with identity checks, for a person or a
  business. Deposits, withdrawals, conversions to a stablecoin, sends to an
  address, share orders. Passkeys, and a way back in after a lost phone.
- **For staff:** review queues, maker-checker approval for large actions, a
  page per customer with a freeze, bank reconciliation, alerts, roles and an
  audit log.
- **For other systems:** signed webhooks, scoped API keys, a partner API
  that reads, and an OpenAPI document with a typed client.
- **For you:** a UI kit with its
  [Storybook](https://ui.fintech-starter.salex.pro), runbooks, and a record of
  each decision.

## What goes wrong with money, and what happens here

- **A double submit** moves the money once. A test sends 20 requests at once
  and one transfer comes out. [How](docs/adr/0005-four-layer-idempotency.md)
- **A balance below zero** is refused by Postgres itself. It cannot tell that
  somebody with direct access raised a balance without a journal: a daily check
  does. [How](docs/ledger.md#invariants)
- **A withdrawal that looks wrong** waits for a reviewer with its money
  locked, and the customer only reads that it is in review.
  [How](docs/flows/screening-holds.md)
- **A stolen session** is not enough to take money out. Each withdrawal needs
  a fresh code or passkey for that amount and that payee.
  [How](docs/step-up.md)
- **An account that is taken over** can be frozen by one member of staff.
  Unfreezing takes two. [How](docs/flows/account-freeze.md)
- **Payments that stop, and nobody notices.** The app knows what is usual at
  this hour and writes to your team. [How](docs/alerts.md)
- **A vendor you want to replace** sits behind a port with a mock, and so do
  the eleven others. [How](docs/providers/README.md)

## Five decisions, and what each one costs

1. **Postgres holds the ledger, or TigerBeetle does, never both.** You choose
   before you go live, and nothing here moves a live ledger later.
   [0013](docs/adr/0013-ledger-store.md)
2. **A code approves one payment, not a session.** Customers are asked every
   time they withdraw. [0023](docs/adr/0023-a-code-approves-one-payment.md)
3. **No worker process.** Requests and a scheduled job carry the background
   work, one event at a time. That is simple to host, and it is the first thing
   to change when volume grows.
   [0007](docs/adr/0007-background-work-on-serverless.md)
4. **Nothing shows as done before the ledger says so.** The app looks slower
   than one that guesses. [0012](docs/adr/0012-no-optimistic-ui-for-money.md)
5. **One person freezes an account, two unfreeze it.** A customer who was
   frozen by mistake waits for the second one.
   [0026](docs/adr/0026-one-person-freezes-two-let-it-go-on.md)

[All of them](docs/README.md#decision-records), with what was turned down.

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
    pages -->|first answers| routes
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

`src/domain` is pure TypeScript with no framework, database or clock.
`src/server` reads and writes around it: a money move commits in one
transaction with its record, its journals, its audit row and its next step.
`src/lib` runs in the browser and never imports the server. ESLint enforces
the direction of every import.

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

[Making it yours](docs/using-it.md) goes through the steps: the ledger store
first, then the name, the vendors one by one, and who gets the alerts.

## What runs on every pull request

Types and layer rules, unit and component tests, tests against a real Postgres
and TigerBeetle, browser tests against the production build, API drift, a leak
scan and CodeQL. [The table](CONTRIBUTING.md#what-each-check-stops) says what
each one stops.

## Not built yet

What a launch with real money still needs, besides real vendors.

- Blocking after a true sanctions match. Staff leave the hold open and freeze
  the account. Nothing marks the money as blocked, and nothing files the
  report that is due.
- Transaction monitoring and reports to the authorities. Each payment is
  checked by itself. Nothing looks for patterns across them.
- The rest of the Travel Rule. The message carries both names, a customer
  number, the address and the amount, and that is less than the EU and US rules
  ask for ([what is left out](docs/flows/travel-rule.md#what-is-left-out)).
- A business reporting a change after approval, such as a new owner. One
  person signs in for it.
- Notes and attachments on a case, and a reason for approving an application.
- Booking the loss when a returned deposit was already spent. Staff can end
  the case, and the ledger does not show who bears it.
- Booking the return of a transfer the app has no bank reference for
  ([why](docs/reconciliation.md#a-return-nothing-can-book)).
- Reconciliation with the records of the custodian and the broker. Only the
  bank's statements are compared
  ([what it leaves out](docs/reconciliation.md#what-it-leaves-out)).
- Linking a bank account. Every customer has the same two made-up accounts.
- Dividends, stock splits and market hours.
- TigerBeetle on a cluster of replicas in the tests, and an import of a live
  ledger from Postgres
  ([what is not kept](docs/ledger-tigerbeetle.md#what-is-not-kept)).
- Inbound webhooks. Vendors are polled for the status instead.
- Webhooks and partner routes for anything but transfers, and a partner API
  that writes ([what integrations leave out](docs/integrations.md#what-it-leaves-out)).
- Email verification. An address is taken as it was given and cannot be
  changed.
- Encryption of customer fields. Names, emails, wallet addresses and the
  owners of a business are in plain columns.
- An enforced content security policy. It only reports, and only on the public
  pages.
- An outside security test.
- Backups, and a restore that was practiced. There is
  [a runbook](docs/runbooks/restoring-a-backup.md), because a restored ledger
  forgets payouts that the bank has made.
- Alerts on errors, tracing and metrics. There are logs with a request id, and
  [alerts](docs/alerts.md) for money that stops.
- Messages to customers. The only mail is about getting back into an account.
- Assigning a case to a person, and escalating it.
- Pruning of finished outbox rows.

---

Built by Alex, a full-stack product engineer who works on contract:
[salex.pro](https://salex.pro). MIT licensed, see [LICENSE](LICENSE).
