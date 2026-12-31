# Demo mode

`DEMO_MODE=on` turns a deployment into a public demo: simulated vendors,
seven people a visitor becomes with one click, and a database that is emptied
and rebuilt every night. It is off by default, and a product keeps it off. With
it off, the demo routes answer 404 and the demo scripts refuse to run. To take
the code out as well, see
[delete what you do not need](using-it.md#delete-what-you-do-not-need).

New demo code that acts asks `demoMode()` (`src/server/demo/mode.ts`) first.

## Running it

A deployment needs no script: [deploying](deploy.md#set-it-up) has the steps.
Set `DEMO_MODE` for the build too. The landing page is prerendered, and pages
that end in `.demo.tsx` are only compiled when it is on.

### On your machine

Give the demo a database of its own:

```bash
docker compose exec postgres createdb -U acme acme_demo
export DEMO_MODE=on \
  DATABASE_URL=postgres://acme:acme@localhost:5432/acme_demo \
  CRON_SECRET="$(openssl rand -hex 24)" AUTH_SECRET="$(openssl rand -hex 32)"
pnpm db:migrate
pnpm demo:seed    # once; pnpm demo:reset builds the world again
pnpm dev          # then open /demo
```

Keep these in the shell, not in `.env.local`. The seed encrypts the personas'
authenticator secrets with `AUTH_SECRET`, so an app started with another one
cannot sign them in. Never point the scripts at a deployment: that would put
its `AUTH_SECRET` and connection string on a laptop.

### When it refuses to start

The app checks its settings at boot and names every wrong one at once, never
its value. Demo mode wants every provider on `mock`, `AUTH_PROVIDER` on
`better-auth`, `LEDGER_STORE` on `postgres`, sign-up off, and a `DATABASE_URL`,
a `CRON_SECRET` and an `AUTH_SECRET` of its own. So `RAILS_PROVIDER` copied over
from the real product stops the boot. `HEARTBEAT_URL` may be set.

## The personas

| Who    | Role         | Good for                                                     |
| ------ | ------------ | ------------------------------------------------------------ |
| Jordan | Customer     | Three months of history, dollars, ACUSD and shares. The tour |
| Sam    | Customer     | What a customer sees before the identity check               |
| Dana   | Customer     | An approved business                                         |
| Casey  | Customer     | A frozen account. Morgan asks to unfreeze it, Riley approves |
| Riley  | Ops reviewer | Reviews, holds, freezing                                     |
| Morgan | Ops admin    | Stuck money, reconciliation, roles, API keys, approvals      |
| Avery  | Auditor      | Reads everything, changes nothing                            |

Their password and authenticator secrets are public, and Morgan is an admin.
**They must never reach a database with real accounts.** Outside demo mode
`pnpm db:seed` and `pnpm persona:fund` write them only when the host in
`DATABASE_URL` is `localhost`, `127.0.0.1` or `::1`. `NODE_ENV` does not count: a
laptop pointed at production is the case this is for.

## The demo page

`/demo` replaces the sign-in form. One button makes a session for a persona
through a server-only endpoint of Better Auth, with no password and no code.
When a page asks for a code later, the dialog offers the persona's current one.

### The tour

One payment, four steps: Jordan sends 25.00 ACUSD to "Watched wallet", Riley
releases the hold, the exchange gets the Travel Rule message, the postings show
the money leave. From 100.00 on it takes Morgan's approval too.

The next step is worked out by a pure function (`src/domain/demo/tour.ts`) from
the state of the payment, the person and the page. A browser test does what the
bar says in bold, so renaming a button on one of these screens fails it.

### When a balance runs low

Every visitor is the same Jordan, and one can spend what the next one needs.
Signing in as Jordan or Dana tops the balance up through the ledger, with a
journal of its own (`demo.topped_up`). A failed top-up is logged as
`demo.top_up.failed` and does not stop the sign-in.

### Starting as a new customer

Visitors who want onboarding, a passkey or an authenticator app of their own
get a throwaway customer: 5 a day for one address, 500 a day in all. After a turn
as staff, `/demo` offers the same browser its own customer again, first in the
list (`src/server/demo/own-visitors.ts`). A signed cookie says whose they are. The
reset deletes them. It cannot delete a passkey from the visitor's device, and the
page says so.

### No password sign-in

The form, sign-in with a passkey and the recovery routes are closed. Each
password check costs a hash, even for an unknown address, so an open form would
let anyone burn the hosting allowance. The lockout of the second factor is off:
the personas' secrets are public, and it would only lock visitors out.

## The demo database

A row in `demo_meta` marks a database as the demo's. It is written once, by the
first build, and only while the database holds nobody but the personas. All
destructive work needs three things: demo mode is on, the row is there, and
everyone in the database was made by the demo, which shows in their ids
(`persona_`, `world_`, `visitor_`). So `DEMO_MODE=on` set by mistake on a database
with customers empties nothing. If a demo database becomes a product's, delete
the row before the first customer comes.

### The reset

One transaction empties the tables and builds the same world again, dated to
now: Jordan's history, and one or more cases in each ops queue. A failure rolls
back to the old world. The rate limit counters survive, so a reset gives nobody
a fresh allowance. Running it, and what its errors mean:
[the runbook](runbooks/demo-reset.md).

## Guard rails

Amounts and write budgets are checked in `defineRoute`. The services know
nothing of them, so the reset can build the world through the same services. One
request can move at most $5,000.00 in, $2,000.00 or 2,000.00 ACUSD out, convert
$2,000.00 or trade 25 shares.

### Write budget

| Per                 | Writes | In         | Code                         |
| ------------------- | ------ | ---------- | ---------------------------- |
| Address             | 100    | 10 minutes | `DEMO_ADDRESS_RATE_LIMITED`  |
| Address, in a day   | 500    | a UTC day  | `DEMO_ADDRESS_DAILY_LIMITED` |
| Session (a visitor) | 40     | 10 minutes | `DEMO_SESSION_RATE_LIMITED`  |
| Person, every visit | 1,000  | 10 minutes | `DEMO_USER_RATE_LIMITED`     |

The tour is fewer than ten. The address comes from `x-forwarded-for`, which
Vercel overwrites. Behind another proxy or a CDN all visitors share its few
addresses and use up each other's budget.

### Limits over time

[The product's limits](limits.md) hold here too, but the sums count one browser,
not all of Jordan's visitors. A visitor's own deposit holds back dollars and not
ACUSD, or the tour could not send what the top-up added.

### What a visitor cannot change

A persona's roles, sign-in, passkeys, identity checks, other sessions and the
addresses they came with: `DEMO_PERSON_FIXED`. Only Casey and a visitor's own
new customer can be frozen. An emergency stop or a paused event type turns
itself off after ten minutes, and only one switch can be turned on in an hour.

Everything else is free to change until the reset. A visitor may find an ops queue
already emptied, or the world's webhook endpoint paused.

### Each tour belongs to its browser

Without this, any visitor playing Riley could reject the hold you are about to
release. Signing in gives the browser a signed cookie, and what the visitor
creates is recorded under a hash of it. Ops actions on that record then need
the same browser, or answer 403 `DEMO_OTHER_TOUR`. Records of the seeded world
belong to nobody and are open to all. A new `AUTH_SECRET` ends every journey.

### Whatever is typed, strangers read

Anyone can be Morgan or Avery and see every record. So the names of addresses,
recipients, API keys and passkeys are picked from a list, `x-request-id` is
ignored, and database errors are withheld from the outbox screen. Only an ACUSD
address is still typed.

### Webhooks go to a sink inside the app

An endpoint can have one URL, and the sender never makes the call: every try is
handed to `src/server/demo/webhook-sink.ts`, whatever the row says. The sink
checks the signature and keeps the body. It answers 503 to the first try of
every `transfer.returned`, to show a retry.

## The build check

`pnpm check:build` fails when a persona's password, authenticator secret or email
is in anything a browser loads, or when a product's build holds the tour. Run it
with the `DEMO_MODE` the build had.

## If you keep the demo and change the product

- **A new table** is emptied every night. To keep it, name it in `KEPT_TABLES`.
- **A changed flow** can fail the world's own check, and then the nightly reset
  keeps the old world. Run `pnpm test:integration src/server/demo`. The three
  months of history are inserted as rows, not played: a test compares them with
  the real flows, and `world/written.ts` has to follow.
- **A new free text field** needs a list in demo mode (`src/server/demo/limits.ts`).
- **A new ops action on a customer's record** needs `needsSameTour` in its gate
  and an entry in `DEMO_JOURNEY_GATED`.
- **A route that anyone can call in a crowd** must not take a second connection
  while it holds a transaction: five at once would freeze the pool. Such routes
  declare `transaction: 'own'` ([the contract](api.md#1-write-the-contract)).
- **After the deploy**,
  [reset by hand](runbooks/demo-reset.md#reset-it-now) if the world changed.

## Browser tests

`pnpm test:e2e` runs the product's journeys with demo mode off, and
`pnpm test:e2e:demo` the demo. Each builds the app and drops a database of its
own first, so the name in `E2E_DATABASE_URL` has to end in `_e2e`.
`E2E_BUILD=skip` reuses the last build. With `E2E_BASE_URL` only the smoke tests
run. They change nothing, so production is a fine target.
