# Fintech Product Starter

A Next.js starter for a money product: a double-entry ledger, idempotent
writes, compliance holds, step-up checks and an ops console, on
simulated providers until you plug in real ones.

[![Three screens of the demo. The customer sees a withdrawal in review, a reviewer releases it, and the record shows its ledger postings.](docs/images/held-withdrawal.jpg)](https://fintech-starter.salex.pro)

The same story as a
[short film](https://fintech-starter.salex.pro/film/held-withdrawal.mp4),
or take the steps yourself in the demo.

Built by [Alex](https://salex.pro), a full-stack product engineer. The
demo's landing page says
[how to work together](https://fintech-starter.salex.pro/#author).

## Try the demo

**[fintech-starter.salex.pro/demo](https://fintech-starter.salex.pro/demo)**:
pick a person and you are in the app as them, with one click. Money and
market data are simulated, and the demo starts fresh every night,
between 04:00 and 06:00 UTC. The people are entered from that page
only: the demo has no password sign-in.

| Person      | Role                          | What you find                                                                                                         |
| ----------- | ----------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Jordan Lee  | Customer, verified            | Dollars, ACUSD and shares to spend, with a history of deposits, orders and withdrawals                                |
| Sam Patel   | Customer, not verified        | What a customer sees before onboarding, with no verified identity and no authenticator                                |
| Dana Ortiz  | Customer, a verified business | Example Bakery, with dollars to spend and the record of who owns and controls it                                      |
| Riley Chen  | Ops reviewer                  | An identity application, a business application, a held withdrawal and a send to an unlisted provider, each to decide |
| Morgan Diaz | Ops admin                     | The whole console: parked transfers, differences with the bank, a dead outbox event, roles, webhooks                  |
| Avery Kim   | Auditor                       | Every queue, the ledger and the audit log, to read and never to change                                                |

You can also start as a new customer of your own, for yourself or for a
business, go through onboarding and set up an authenticator app. When something asks a demo
person for a code, the dialog offers the one their authenticator shows
now. A real product asks your own authenticator app.

## What it solves

- **A double submit.** A retry runs the work once: every money write
  carries an idempotency key, the record keeps it under a unique index,
  and the ledger posts each journal once. A second click sends nothing,
  since a form has one request on its way at a time.
  [ADR 0005](docs/adr/0005-four-layer-idempotency.md)
- **A balance that goes negative.** Balances move only through balanced
  journals, and Postgres itself refuses a customer balance below zero
  or a change to a posted entry, even from a query typed by hand.
  [The ledger](docs/ledger.md#invariants)
- **A compliance hold.** Screening checks every withdrawal. A flagged
  one waits for a person in the ops console with its money locked, and
  the customer is told only that it is in review.
  [Screening holds](docs/flows/screening-holds.md)
- **A send with nobody named.** A send of ACUSD to an outside address
  waits until the provider that receives it has taken the names of both
  sides, or a person has settled it. A send to a wallet that no provider
  holds goes on by itself below 1,000 ACUSD (a setting), or when the
  vendor shows that the customer controls it. The data is not all the
  rules ask for. [The Travel Rule](docs/flows/travel-rule.md)
- **A sensitive action without a fresh check.** Withdrawals, new
  addresses, role changes and the riskier ops actions ask for a fresh
  code or a passkey. The grant is kept on the server for one session and
  one scope, and a withdrawal's is spent with the write.
  [Step-up](docs/step-up.md)
- **An API that drifts from its contract.** Each route is built from one
  zod contract. The OpenAPI document and the typed client are generated
  from the contracts, and CI fails when they fall behind.
  [ADR 0010](docs/adr/0010-openapi-from-zod-contracts.md)
- **Being tied to one vendor.** Identity and business checks, screening, the bank,
  its statements, custody, the issuer, the broker, market data and the
  Travel Rule vendor sit behind ports,
  with a deterministic mock as the default, and sign-in sits behind an
  adapter. [Providers](docs/providers/README.md),
  [ADR 0008](docs/adr/0008-auth-behind-an-adapter.md)
- **Staff acting on their own records.** A member of staff who is also a
  customer does not see their own records in the console: lists leave
  them out, and a page or an action about one answers 404.
  [The ops console](docs/ops.md#what-every-screen-shares)
- **A stuck background job.** Follow-up work is an outbox row saved with
  the change that causes it, retried, then marked dead for a person. The
  console shows what is stuck and has an emergency stop, and a runbook
  says what to do. [Runbook](docs/runbooks/stuck-background-work.md)
- **Payments that stop, and nobody notices.** A job that is switched off
  by mistake raises no error: money only stops coming. The app compares
  each flow with the same hours of the last four weeks and sends a message
  to your team's chat. It tells of stuck money, a job that fails and a
  ledger that does not add up the same way. Messages do not go through the
  queue they watch, so you also hear when that queue is stopped.
  [Alerts](docs/alerts.md)
- **Telling another system what happened.** Webhooks are signed by the
  Standard Webhooks spec, retried from the outbox and sent only to
  public addresses, and a read-only partner API with scoped, hashed API
  keys lets a system catch up on what it missed.
  [Integrations](docs/integrations.md)

## A three-minute tour

On the [demo](https://fintech-starter.salex.pro/demo), where the same
four steps are the first thing on the page. A payment is stopped by a
check, a person lets it go, and the books show where the money went.
Take every step in one browser: what you make there, only that browser
can work as staff.

1. **A check stops a payment.** As Jordan, open `/app/withdraw`, choose
   **To an address** and withdraw `25.00` ACUSD to "Watched wallet". It
   asks for a code first: the dialog offers the demo's, so press **Use
   this code**, then **Verify**. The withdrawal says it is in review:
   the mock screening watches that address, and Jordan is told no more
   than that.
2. **A person decides.** Press **Switch person** in the banner at the
   top of the page and go on as Riley. `/ops/holds` lists the hold of
   25.00 ACUSD. Yours is near the end of the list: another visitor's of the
   same amount cannot be released from your browser. Open it and
   press **Release**, which asks for Riley's code, offered the same way.
3. **The other side is told who is paying.** "Watched wallet" is an
   account at an exchange, so the send does not go out yet. Open
   `/ops/travel-rule`, choose **All** and open the record of your 25.00
   ACUSD. It says who sends, who receives and what was sent to the
   exchange, and shows as satisfied once the mock exchange accepts,
   within half a minute.
4. **The books show it.** Open the withdrawal under **All** at
   `/ops/transfers`, the newest first. Its postings show the lock and,
   once the mock chain confirms the send, the settlement, within half a
   minute. The page updates by itself.

Every visitor is the same Jordan, who starts each night with 2,000
ACUSD, enough for 80 tours. If less than 25.00 is left, convert `30.00`
dollars first at `/app/convert`.

After the tour, look around as anyone else. Morgan has the day on which
the bank and the ledger differ, and approves what takes two people, from
$100. **Start as a business** applies for a company.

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
        ports["Provider ports<br/>kyc, kyb, screening, rails, custody,<br/>issuer, broker, market data,<br/>bank statements, Travel Rule"]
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

## The patterns

What is built, why it matters when the product holds money, and where
to read it.

| Pattern                                       | Why it matters in a money product                                                                                                              | Code                                                                                                               | Doc                                                                                                             |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| Exact money                                   | A float loses cents, and a lost cent is a reconciliation break                                                                                 | [`src/domain/money`](src/domain/money)                                                                             | [ADR 0003](docs/adr/0003-money-as-bigint.md)                                                                    |
| The double-entry ledger                       | Every balance is explained by journals, and the database refuses a negative one                                                                | [`src/domain/ledger`](src/domain/ledger), [`src/server/ledger`](src/server/ledger)                                 | [The ledger](docs/ledger.md), [ADR 0004](docs/adr/0004-ledger-buckets.md)                                       |
| The ledger in Postgres or in TigerBeetle      | At high volume a few busy accounts make every transfer wait in line. A second database ends that, and can disagree with the first              | [`src/server/ledger`](src/server/ledger)                                                                           | [ADR 0013](docs/adr/0013-ledger-store.md), [TigerBeetle](docs/ledger-tigerbeetle.md)                            |
| Idempotent writes                             | Networks retry and people double click, and money must move once                                                                               | [`src/server/idempotency`](src/server/idempotency), [`src/lib/api/idempotency.ts`](src/lib/api/idempotency.ts)     | [ADR 0005](docs/adr/0005-four-layer-idempotency.md)                                                             |
| The outbox, and background work on serverless | Follow-up work is saved with the change and retried until it is done or a person takes over, and a repeated provider call carries the same key | [`src/server/outbox`](src/server/outbox), [`src/server/work`](src/server/work)                                     | [ADR 0006](docs/adr/0006-postgres-outbox.md), [ADR 0007](docs/adr/0007-background-work-on-serverless.md)        |
| State machines with timelines                 | A record moves only the way its flow allows, and the customer reads each step in words                                                         | [`state-machine.ts`](src/domain/shared/state-machine.ts), [`src/server/transitions`](src/server/transitions)       | [Timelines](docs/api.md#a-timeline-for-the-customer)                                                            |
| Step-up, with grants kept on the server       | While step-up is on, a stolen session alone cannot send money out                                                                              | [`step-up-guard.ts`](src/server/auth/step-up-guard.ts), [`policy.ts`](src/domain/step-up/policy.ts)                | [Step-up](docs/step-up.md), [ADR 0009](docs/adr/0009-step-up-grants-on-the-server.md)                           |
| Passkeys, for sign-in and step-up             | A look-alike page can ask for a code and cannot ask for a passkey, and adding one takes a fresh check                                          | [`passkeys.ts`](src/server/auth/better-auth/passkeys.ts)                                                           | [Step-up](docs/step-up.md#verifying-with-a-passkey), [ADR 0016](docs/adr/0016-passkeys.md)                      |
| Roles, and one gate per action                | The server and the screen agree on what a person may do, and why not                                                                           | [`permissions.ts`](src/domain/authz/permissions.ts), [`gate.ts`](src/domain/ops/gate.ts)                           | [Gates and actions](docs/ops.md#gates-and-actions)                                                              |
| Business onboarding                           | Who owns and controls a business takes judgement, so checks report, a person decides, and names stay out of the logs that cannot be edited     | [`src/domain/business`](src/domain/business), [`src/server/business`](src/server/business)                         | [Business onboarding](docs/flows/business-onboarding.md), [ADR 0017](docs/adr/0017-a-business-is-a-customer.md) |
| The Travel Rule before the payout             | A send waits until the rule or a person settles it, no way to the custodian goes around that, and the names held can be deleted                | [`src/domain/travel-rule`](src/domain/travel-rule), [`src/server/travel-rule`](src/server/travel-rule)             | [The Travel Rule](docs/flows/travel-rule.md), [ADR 0019](docs/adr/0019-the-travel-rule-before-the-payout.md)    |
| A second person for large ops actions         | From an amount you set, one person asks and another approves, on the record they both saw, and approving does it in the same transaction       | [`src/domain/approvals`](src/domain/approvals), [`src/server/approvals`](src/server/approvals)                     | [A second person](docs/flows/second-approval.md), [ADR 0020](docs/adr/0020-a-second-persons-approval.md)        |
| Staff never see their own records             | Nobody reviews, releases or reads the trail of their own money                                                                                 | [`own-records.ts`](src/server/ops/own-records.ts)                                                                  | [The ops console](docs/ops.md#what-every-screen-shares)                                                         |
| Contracts and the drift check                 | The server, the docs and the client describe the same API                                                                                      | [`src/server/http`](src/server/http), [`openapi.json`](openapi/openapi.json)                                       | [The API](docs/api.md), [ADR 0010](docs/adr/0010-openapi-from-zod-contracts.md)                                 |
| Providers behind ports, with mocks            | Pending, returned and held states are real from the first flow, with no vendor account                                                         | [`src/server/providers`](src/server/providers)                                                                     | [Providers](docs/providers/README.md), [ADR 0011](docs/adr/0011-mock-providers-by-default.md)                   |
| Reconciliation with the bank                  | The ledger can agree with itself and still be wrong about the bank, so each difference is shown, explained to the cent and never booked away   | [`src/domain/reconciliation`](src/domain/reconciliation), [`src/server/reconciliation`](src/server/reconciliation) | [Reconciliation](docs/reconciliation.md), [ADR 0018](docs/adr/0018-bank-reconciliation.md)                      |
| Alerts that go past what they watch           | The worst faults raise no error, so the app reports silence too. An alert about a stopped queue does not wait in it                            | [`src/domain/alerts`](src/domain/alerts), [`src/server/alerts`](src/server/alerts)                                 | [Alerts](docs/alerts.md), [ADR 0022](docs/adr/0022-alerts-go-past-what-they-watch.md)                           |
| No optimistic success for money               | A customer who sees "sent" acts on it, so nothing shows as done before the ledger says so                                                      | [`polling.ts`](src/lib/api/polling.ts), [`query-policy.ts`](src/lib/api/query-policy.ts)                           | [ADR 0012](docs/adr/0012-no-optimistic-ui-for-money.md)                                                         |
| The append-only audit log                     | Who did what is kept, with secrets removed, in a table that refuses edits                                                                      | [`src/server/audit`](src/server/audit), [`redact.ts`](src/domain/audit/redact.ts)                                  | [Audit log](docs/ops.md#audit-log)                                                                              |
| The ops console                               | Staff work holds, reviews and stuck money through the same rules as the API                                                                    | [`src/app/(ops)/ops`](<src/app/(ops)/ops>), [`src/components/ops`](src/components/ops)                             | [The ops console](docs/ops.md)                                                                                  |
| The leak scan and supply chain rules          | A push is scanned before it leaves, and again in CI, for names the team keeps private, and a new package waits a week before it installs       | [`leak-scan.mjs`](scripts/leak-scan.mjs), [`pnpm-workspace.yaml`](pnpm-workspace.yaml)                             | [Supply chain](docs/security.md#supply-chain)                                                                   |
| Demo mode                                     | A public demo runs on simulated money and fails closed everywhere else                                                                         | [`src/server/demo`](src/server/demo)                                                                               | [Demo mode](docs/demo.md)                                                                                       |

## Quickstart

You need Node 24, pnpm 10 (`corepack enable` sets up the pinned one) and
Docker.

```bash
pnpm i
docker compose up -d   # Postgres 17 on localhost:5432
pnpm db:migrate        # create the tables
pnpm db:seed           # reference data and the six people; prints their password
pnpm dev
```

`pnpm db:seed` adds the six people only to a database on this machine
(localhost, 127.0.0.1 or ::1). Pointed anywhere else, it writes the
reference data alone and says so, and in demo mode it does not run.

Then open:

- http://localhost:3000/sign-in, as `jordan.lee@example.org` with the
  password the seed printed. `pnpm persona:code jordan` prints the code
  Jordan's authenticator app would show.
- `/app` for the customer's side. Locally Jordan starts with no money:
  `pnpm persona:fund jordan 250.00` gives Jordan some, and a deposit at
  `/app/deposit` works too.
- `/ops` as `riley.chen@example.org` or `morgan.diaz@example.org`, with
  `pnpm persona:code riley` or `morgan`.
- http://localhost:3000/api/openapi.json for the API, and
  `pnpm storybook` for the UI kit.

The defaults work for local development. Copy `.env.example` to
`.env.local` to change a setting. Background work runs after each write.
To run it by hand, set `CRON_SECRET` in `.env.local` and call the tick
as [the runbook](docs/runbooks/stuck-background-work.md#ask-a-run-what-it-did)
shows.

On a plain local database the ops queues are empty, and the demo page
is off. To see the demo world on this machine, make a new database,
migrate it, run `pnpm demo:seed` on it and start the app, all with the
settings demo mode needs: [docs/demo.md](docs/demo.md#setting-up-and-by-hand)
has the commands. A deployment sets itself up instead:
[docs/deploy.md](docs/deploy.md) has the steps, and no script runs
against it.

## Using it as a starter

1. **Choose the ledger store first.** `LEDGER_STORE` is `postgres` unless
   you say otherwise, and there a money move commits with its record. If a
   few accounts will take part in most of your transfers, and there will
   be many, read [ADR 0013](docs/adr/0013-ledger-store.md) before you build
   on it. It says when TigerBeetle is the better choice.
   [The ledger in TigerBeetle](docs/ledger-tigerbeetle.md) says what you
   need for it and what can go wrong between two databases, and
   `pnpm ledger:bench` compares the two on your machine. Nothing here moves
   a live ledger later.
2. **Rename the product.** `siteConfig` in
   [`src/lib/site.ts`](src/lib/site.ts) holds the name, the brand, the
   addresses and the author the landing page names in demo mode. Three
   pictures show Acme under this starter's name, and no script makes
   them, so replace them with your own: the share image
   [`opengraph-image.png`](<src/app/(marketing)/opengraph-image.png>)
   with its alt text next to it, the film and its still in
   [`public/film`](public/film), and the picture at the top of this
   README. The UI kit and the tokens are `@acme/ui` and
   `@acme/design-tokens`, and the made-up assets are in
   [`src/domain/money/assets.ts`](src/domain/money/assets.ts).
3. **Replace a mock provider with a real one.** Write an adapter behind
   the same port and keep the promises the mock keeps:
   [adding a real adapter](docs/providers/README.md#adding-a-real-adapter).
   The mock stays for development and the tests.
4. **Switch the identity provider.** Set `AUTH_PROVIDER` and wire the
   adapter: [Auth0](docs/auth/auth0.md) or [Clerk](docs/auth/clerk.md).
   Their claim mapping is written and tested, and the routes, the
   step-up guard and the tests do not change.
5. **Have somebody told.** Set `ALERTS_PROVIDER` to `webhook` with the
   address of your team's chat, and give `HEARTBEAT_URL` a service that
   expects a call after every scheduled run
   ([alerts](docs/alerts.md#setting-it-up)).
6. **Keep demo mode off.** It is off unless `DEMO_MODE` is `on`. With it
   off, every demo route answers 404, the banner is gone and the demo
   scripts refuse to run. Remove the `/api/cron/demo-reset` entry from
   `vercel.json`, and [docs/deploy.md](docs/deploy.md) says what else a
   real deployment changes. `pnpm db:seed` adds the demo people only to
   a database on this machine or in demo mode, and `pnpm persona:fund`
   runs only there.
7. **Delete what you do not need.** The demo's own modules sit in
   folders and files named `demo`, and those that act ask `demoMode()`
   first. Other files call in at the edges, and these are examples, not
   the whole list: the root layout, the landing page, the app shell and
   the two area layouts (the banner, the code panel and the caps in the
   money forms' hints), `AppProviders` with `DemoCapsProvider`,
   `StepUpProvider`, the money forms, the sign-in, security and
   withdraw pages, the redirect to `/demo` in the proxy and the page
   access check, the settings check in `src/server/env.ts`, Better
   Auth's settings and its served endpoints, the demo limits in
   `defineRoute`, the problem codes in `problem.ts`, `contract.ts` and
   the contracts index, the switches and the event errors in the ops
   console and background work, `/api/version`, the step-up check, the
   schema index and the scripts. Search for `demoMode` and for imports
   from a `demo` folder or file to find each one, and remove the calls
   along with the folders. The `demo_meta` table goes with a migration
   of its own: drop it from the schema and run `pnpm db:generate`. To
   keep the local seed and the `persona:` scripts, first take the demo
   branch out of `src/server/demo/where-people-go.ts` (its demo mode
   case and `demoDatabaseRefusal`) and out of the two scripts that call
   it. They then need only `src/domain/demo/personas.ts`,
   `src/server/demo/credentials.ts` and `where-people-go.ts` itself:
   keep those three and move them out of the `demo` folders, or keep
   them where they are. Each flow is a folder in `src/domain`, one in
   `src/server`, its routes and its screens. The auth stubs you do not
   use go too.

## The checks every change passes

| Check                 | Command                               | What it stops                                                                              |
| --------------------- | ------------------------------------- | ------------------------------------------------------------------------------------------ |
| Lint and format       | `pnpm lint`, `pnpm format:check`      | Code that breaks the layer rules, the rules of hooks or the formatting                     |
| Prose                 | `pnpm check:prose`                    | A dash, a hype word or a broken link in the docs                                           |
| Types                 | `pnpm typecheck`                      | A type error in the app or the packages                                                    |
| Unit and components   | `pnpm test`                           | A broken rule in the domain, a component state, a route without its contract               |
| Integration           | `pnpm test:integration`               | A race, a double effect or a broken constraint, against a real Postgres 17                 |
| Migrations            | `pnpm db:generate`                    | A schema change without its migration                                                      |
| API drift             | `pnpm api:check`                      | An OpenAPI document, client types or step-up list that no longer match the code            |
| API breaking changes  | `pnpm api:breaking`                   | A change to the OpenAPI document that breaks a client, unless it is declared               |
| Build checks          | `pnpm build`, `pnpm check:build`      | A static page without its content, or a demo secret in what the browser loads              |
| End to end            | `pnpm test:e2e`, `pnpm test:e2e:demo` | A journey that fails in a browser, against the production build, with demo mode off and on |
| Leak and secret scans | `pnpm leak-scan`, and gitleaks in CI  | A term from a private denylist, an unapproved binary or a secret in the history            |
| CodeQL                | In CI only                            | Reports security problems it finds in the code and the workflow files                      |

`pnpm check` runs lint, types, API drift and both test suites. CI runs
every row on each pull request, and the leak scan also runs before
every push. CodeQL also runs weekly. Its findings show in a check that
GitHub adds to the pull request.

## Docs

- [The API](docs/api.md): what a request goes through, the errors, and
  how to add a route.
- [Step-up](docs/step-up.md): from the click to the write.
- [The ledger](docs/ledger.md): accounts, buckets, each flow's journals
  and what the database enforces.
- [The ledger in TigerBeetle](docs/ledger-tigerbeetle.md): one money move
  through two databases, and every point where it can be cut off.
- [Reconciliation](docs/reconciliation.md): the ledger against the
  bank's statements, the breaks and the proof of a day.
- [Alerts](docs/alerts.md): what is watched, how silence is found, who is
  told and how to set it up.
- [Providers](docs/providers/README.md): ports, mocks and real adapters,
  with a page per kind.
- Flows: [onboarding](docs/flows/onboarding.md),
  [business onboarding](docs/flows/business-onboarding.md),
  [deposit](docs/flows/deposit.md),
  [withdrawal](docs/flows/withdrawal.md),
  [screening holds](docs/flows/screening-holds.md),
  [the Travel Rule](docs/flows/travel-rule.md),
  [a second person's approval](docs/flows/second-approval.md),
  [orders](docs/flows/orders.md) and
  [conversion](docs/flows/conversion.md).
- [Integrations](docs/integrations.md): API keys, the partner API,
  webhooks, how to check a signature, and rotation.
- [The ops console](docs/ops.md): who can do what, every route, gates
  and actions, and how to add a screen.
- [Demo mode](docs/demo.md) and [deploying the demo](docs/deploy.md).
- Runbooks: [an alert came](docs/runbooks/alerts.md),
  [background work is stuck](docs/runbooks/stuck-background-work.md),
  [reconciliation](docs/runbooks/reconciliation.md),
  [TigerBeetle](docs/runbooks/tigerbeetle.md),
  [the nightly reset](docs/runbooks/demo-reset.md) and
  [rotating a secret](docs/runbooks/secret-rotation.md).
- Auth: [Better Auth](docs/auth/better-auth.md), the default, and the
  stubs for [Auth0](docs/auth/auth0.md) and [Clerk](docs/auth/clerk.md).
- [The threat model](docs/security.md), [reporting a problem](SECURITY.md)
  and [contributing](CONTRIBUTING.md).
- [The UI kit](packages/ui/README.md).
- Decision records:
  [0001 one app with a pure domain](docs/adr/0001-one-app-with-a-pure-domain.md),
  [0002 Postgres through Drizzle](docs/adr/0002-drizzle-and-postgres.md),
  [0003 money as bigint](docs/adr/0003-money-as-bigint.md),
  [0004 ledger buckets](docs/adr/0004-ledger-buckets.md),
  [0005 idempotency in four layers](docs/adr/0005-four-layer-idempotency.md),
  [0006 the outbox](docs/adr/0006-postgres-outbox.md),
  [0007 background work on serverless](docs/adr/0007-background-work-on-serverless.md),
  [0008 auth behind an adapter](docs/adr/0008-auth-behind-an-adapter.md),
  [0009 step-up grants on the server](docs/adr/0009-step-up-grants-on-the-server.md),
  [0010 OpenAPI from zod contracts](docs/adr/0010-openapi-from-zod-contracts.md),
  [0011 mock providers by default](docs/adr/0011-mock-providers-by-default.md),
  [0012 no optimistic UI for money](docs/adr/0012-no-optimistic-ui-for-money.md),
  [0013 the ledger store](docs/adr/0013-ledger-store.md),
  [0014 API keys](docs/adr/0014-api-keys.md),
  [0015 outbound webhooks](docs/adr/0015-outbound-webhooks.md),
  [0016 passkeys](docs/adr/0016-passkeys.md),
  [0017 a business is a customer](docs/adr/0017-a-business-is-a-customer.md),
  [0018 bank reconciliation](docs/adr/0018-bank-reconciliation.md),
  [0019 the Travel Rule before the payout](docs/adr/0019-the-travel-rule-before-the-payout.md),
  [0020 a second person's approval](docs/adr/0020-a-second-persons-approval.md),
  [0021 a register next to TigerBeetle](docs/adr/0021-a-register-next-to-tigerbeetle.md),
  [0022 alerts go past what they watch](docs/adr/0022-alerts-go-past-what-they-watch.md).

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
- Backup codes, password reset, email verification, and a way back in
  for someone who lost both their authenticator and their passkeys.
- Reconciliation with the records of the custodian and the broker. Only
  the bank's statements are compared, and no correction is posted from
  there ([what it leaves out](docs/reconciliation.md#what-it-leaves-out)).
- Booking the return of a transfer the app has no bank reference for,
  such as a payout staff marked settled after the bank's answer was
  lost. The difference shows and a person can end it, and the customer's
  money is settled outside the app
  ([why](docs/reconciliation.md#a-return-nothing-can-book)).
- TigerBeetle on a cluster of replicas, in the tests. They run on one. And
  a tool that imports a live ledger from Postgres: the store is chosen
  before the first journal
  ([what is not kept](docs/ledger-tigerbeetle.md#what-is-not-kept)).
- Tracing and metrics. There are logs with a request id, and
  [alerts](docs/alerts.md) for money that stops.
- Encryption of customer fields. Names, emails, wallet addresses and the
  owners of a business are in plain columns. A whole bank account number is
  never stored.
- Pruning of finished outbox rows.
- An enforced content security policy. It reports and does not block,
  and covers the public pages only.
- Totals over time for a second person's approval. It looks at one action
  at a time, so a payment split under the amount is not caught
  ([what it leaves out](docs/flows/second-approval.md#what-it-leaves-out)).
- A customer's page in the ops console, and search by a person's name
  or email. Staff find a record by its id or its reference.
- Notes and attachments on a case, and a written reason for releasing
  a hold or approving an application. A rejection carries a reason
  from a list.
- Assigning a case to a person, escalating it, and freezing an account
  or its funds.

---

Built by Alex, full-stack product engineer, [salex.pro](https://salex.pro). MIT
licensed: see [LICENSE](LICENSE).
