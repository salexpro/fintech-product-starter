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

`/demo` is the way in. It lists the five personas in two groups,
customers and staff, each with who they are, what they start with and
one button, "Continue as Jordan". One button signs the visitor in as
that person and opens their home: `/app` for a customer, `/ops` for
staff. One more card, "Start as a new customer", makes a customer of
the visitor's own. Below them, "A one-minute tour" follows a withdrawal
that screening holds, step by step, each step naming who does it and
linking to its screen:

1. Jordan deposits dollars (`/app/deposit`).
2. Jordan buys a share (`/app/trade`).
3. Jordan converts dollars to ACUSD (`/app/convert`).
4. Jordan withdraws ACUSD to the Watched wallet, which asks for a code
   (`/app/withdraw`).
5. Jordan sees the withdrawal in review (`/app/transfers`).
6. Riley releases the hold (`/ops/holds`).
7. Riley looks at the transfer's postings (`/ops/transfers`).

A tour link signs the visitor in as the step's person first when they
are someone else. A test checks every link against the pages there are.

Sam shows what a customer sees before onboarding. The demo keeps the
personas as it set them up, so going through onboarding and setting up
an authenticator app are tried as a new customer, and both cards say
so.

Someone already signed in is told who they are, and can carry on or
pick someone else. The page answers 404 outside demo mode, and is not
indexed. The landing page leads with "Try the demo" in demo mode, and
is as before without it.

### Signing in as a persona

`POST /api/demo/sign-in` (`signInAsPersona`) takes `{ "persona":
"jordan" }` and nothing else: any other field is refused, credentials
included. It signs in through Better Auth's own server API, in the two
steps the sign-in form takes: the password, then the authenticator code
for a persona who has one. Better Auth makes the session, so the
session is the one the form would give and nothing else in the app can
tell. The credentials are read on the server from `credentials.ts` and
never leave it.

The new session is made first. The session the visitor had ends only
once it exists, so a refusal leaves them signed in as they were. Every
sign-in makes a session of its own: two visitors who pick Jordan are
two sessions, and one signing out leaves the other signed in.

The demo signs in through an instance of Better Auth of its own, the
same as the app's but without the plugin that copies cookies into
Next.js's store. The route sends the new session's cookie and nothing
else, and a refusal sends no cookie at all.

When signing in as a persona does not work, the refusal says why:

| Answer                         | When                                                              |
| ------------------------------ | ----------------------------------------------------------------- |
| 409 `DEMO_PERSONA_UNAVAILABLE` | The persona is not as the demo set them up, until it starts fresh |
| 429 `DEMO_PERSONA_BUSY`        | Better Auth holds their sign-in back: try again in a few minutes  |
| 503 `SERVICE_UNAVAILABLE`      | The personas are not there, for a moment during the reset         |

Each refusal is logged as the event `demo.persona.unavailable`, with
the reason.

### The sign-in form in demo mode

The demo people's password is public. Typed into the form, it would
lead to their second factor, and ten wrong codes there would lock that
person for every visitor. So in demo mode the form refuses a demo
person's address over HTTP, with `DEMO_PERSONA_SIGN_IN_FORM` and a
sentence pointing to `/demo`, and the sign-in page says the demo people
are picked there. The demo page's own server calls are not refused.

Better Auth's lockout of a second factor is off in demo mode too
(`secondFactorLockout` in `src/server/auth/better-auth/auth.ts`). The
personas' secrets are public, so the lock protects nothing for them,
and nobody reaches a visitor's second factor with a password over HTTP,
since nobody knows it. With demo mode off the lockout is as before.

### The demo authenticator

A demo person with an authenticator app finds its code in a panel at
the bottom of the app and the ops console: the six digits, the seconds
left, a copy button, and a line saying a real product would ask your
own authenticator app. It reads `GET /api/demo/authenticator`
(`getDemoAuthenticator`), which answers with the code and how long it
lasts, never the secret, and only for the person signed in. Sam, a new
customer and anyone else get 404, and no panel.

The panel sits in the flow of the page, at its end, and sticks to the
bottom of the screen while the page scrolls. It covers none of the
page: the page ends above it. It stays under the page's menus and
dialogs.

While the step-up dialog is open, the dialog shows the code itself,
under its field: the code, its seconds left and "Use this code", which
puts the code in the field and moves the focus to Verify. It is inside
the dialog, so it can be read, pressed and reached by keyboard, and
what it did is said in a polite live region there. The UI kit's
`StepUpDialog` takes it as `codeHelp`.

The panel and the dialog ask again when the code runs out. They hide
on a 404 or a 401. On a 429 they say so and ask again after the wait.

A code works once in each session. For a demo person in demo mode, the
grant keeps the code it came from per session, not per person, so one
visitor, or a script, cannot spend the codes of every other visitor as
that person.

### Starting as a new customer

`POST /api/demo/visitors` (`startDemoVisitor`) makes a customer with a
made-up name, such as "Visitor 4821", an address under `example.org`,
the customer role and no verified identity or authenticator, and signs
the visitor in as them at `/app/onboarding`.

The visitor's password is worked out on the server from their id with
the app's secret. It is never stored, only Better Auth's hash of it, and
never sent. Nobody types it: the server signs the visitor in with it,
and gives it again when they set up an authenticator app. Changing the
secret changes it, which signs every visitor out, as it signs out
everyone else.

Two caps, in `src/domain/demo/visitors.ts`: one address can start 5 a
day (`DEMO_VISITOR_LIMIT`), and the demo takes 500 a day
(`DEMO_VISITORS_FULL`). A day is a UTC day. An address is counted by
`clientAddressKey`: an IPv6 address by its first 64 bits, so one host
moving inside its block is one address. The counts are kept in the
rate limit table under `demo.visitors:`, and a refused request counts
for nothing. The demo's total is counted last, so the row every visitor
waits on is not held while a password is hashed. The visitors go at
the nightly reset. The counts do not, so the caps hold across it.

New customers start only in the demo's own database: until its
`demo_meta` row exists, the route answers 503, the demo is being set
up. A visitor in a database that is not marked yet would stop
`pnpm demo:seed` from marking it, and every reset after.

A visitor sets up an authenticator app on the Security page as anyone
would, except that the page skips the password, which they never saw.
It calls `POST /api/demo/authenticator/setup`
(`startDemoAuthenticatorSetup`), which gives Better Auth the password
through its own server API and answers with the QR address and the key.
The visitor adds the key to their own app and confirms it with a code,
and can then pass step-up, and withdraw. A demo person is refused there
with `DEMO_PERSON_FIXED`, and their Security page says to start as a
new customer.

Morgan, the ops admin, can give a new customer a staff role in
`/ops/users`. That is left on purpose: it shows roles working, and the
nightly reset removes the visitor and the role.

### The routes

| Route                                | Who may call it                         | Rate limit                            |
| ------------------------------------ | --------------------------------------- | ------------------------------------- |
| `POST /api/demo/sign-in`             | Anyone                                  | 10 a minute per address               |
| `POST /api/demo/visitors`            | Anyone                                  | 10 a minute per address, and the caps |
| `GET /api/demo/authenticator`        | A demo person with an authenticator app | 300 a minute per session              |
| `POST /api/demo/authenticator/setup` | A visitor who started as a new customer | 10 in 10 minutes per session          |

The writes count against the demo's write budget as well (see the
guard rails below).

Each one is wrapped by `demoOnly` (`src/server/demo/route-guard.ts`).
Outside demo mode it answers 404 before anything else: no session is
read, nothing is counted, and the body is not looked at. In demo mode
it refuses a write a browser sent from another site, by
`Sec-Fetch-Site`, or by `Origin` when there is no `Sec-Fetch-Site`: a
sibling subdomain and an opaque `Origin: null` are refused too. A
request with neither header, as a script sends, has no cookie to abuse
and goes through.

### After the nightly reset

In demo mode a page that would send a signed-out visitor to `/sign-in`
sends them to `/demo` instead, keeping where they were going: the
proxy, the layouts of the app and the console, and signing out. The
page then says in one line that the demo starts fresh every night,
which is how a session the reset ended arrives there. Picking someone
takes them back where they were going when that person can see it, and
home otherwise. `/sign-in` still works for anyone who types it.

### Full-screen pages and the banner

A page frame that fills the screen uses `min-h-frame` instead of
`min-h-dvh`: the sign-in layout, the demo layout, the app shell and the
full-page notices. With the banner above it, the frame takes the height
the banner leaves, however many lines it wraps to. Without the banner it
is the height of the screen, as before.

### Shared personas

Every visitor who picks Jordan is the same Jordan. So:

- What one visitor does as Jordan, every visitor as Jordan sees. What
  makes Jordan who they are, their roles, their sign-in, their identity
  checks and the addresses the demo gave them, the demo keeps as it is
  (see the guard rails below).
- Each visitor still has a session of their own. The limits count per
  session, and so does a used step-up code.

### Where it lives

| File                                | What it does                                        |
| ----------------------------------- | --------------------------------------------------- |
| `src/app/(demo)/demo/page.tsx`      | The page                                            |
| `src/components/demo/`              | Its buttons, the tour, the panel, the dialog's help |
| `src/app/api/demo/`                 | The four routes                                     |
| `src/server/http/contracts/demo.ts` | Their contracts                                     |
| `src/server/demo/sign-in.ts`        | Signing in through Better Auth's server API         |
| `src/server/demo/authenticator.ts`  | The code of a persona's app                         |
| `src/server/demo/visitor.ts`        | A new customer, within the caps, and their password |
| `src/server/demo/step-up.ts`        | A persona's used codes, per session                 |
| `src/server/demo/route-guard.ts`    | 404 outside demo mode, and the same-site check      |
| `src/domain/demo/visitors.ts`       | The caps and the refusal codes                      |
| `packages/ui/StepUpDialog`          | The dialog, with `codeHelp` under its field         |

## The demo world and its reset

Lane B fills this in.

## Guard rails

The demo is open to anyone. These limits keep it small, shared fairly
and free of what visitors type. They hold in demo mode only: with it
off, nothing below runs, and a test sends every route of the app past
every limit to prove it (`src/server/demo/limits.routes.test.ts`).

### They are on requests, not on services

`defineRoute` applies every limit below to a request as it comes in
(`src/server/demo/limits.ts`). The services behind the routes never
ask. The nightly reset builds the demo world by calling those services
directly, with demo mode on, and is never held back by a cap
(`src/server/demo/limits-services.integration.test.ts`).

### Amount caps

Smaller than the product's own limits, and enough for the tour. The
constants are in `src/domain/demo/limits.ts`.

| What         | Most in one request          | Code                        |
| ------------ | ---------------------------- | --------------------------- |
| A deposit    | $5,000.00                    | `DEMO_DEPOSIT_TOO_LARGE`    |
| A withdrawal | $2,000.00, or 2,000.00 ACUSD | `DEMO_WITHDRAWAL_TOO_LARGE` |
| An order     | 25 shares                    | `DEMO_ORDER_TOO_LARGE`      |
| A conversion | $2,000.00                    | `DEMO_CONVERSION_TOO_LARGE` |

A request past a cap is answered 422 with its code, a sentence such as
"In the demo, a deposit is at most $5,000.00.", and the field it is
about in `errors`, so the form shows it under the field. A request at
the cap goes through.

### Write budget

Every request through `defineRoute` that changes something counts
against the budgets below, on top of the route's own rate limit. A
request from someone signed in counts against all three; a public
write, such as the demo's own sign-in, against the address alone. Reads
are never counted, and neither are the scheduled routes under
`/api/cron`. Better Auth's own endpoints under `/api/auth`, sign-in and
the second factor among them, are not built with `defineRoute` and are
not counted here: they have Better Auth's own limit, 100 requests a
minute for each address and path.

| Per                 | Writes | In         | Code                        |
| ------------------- | ------ | ---------- | --------------------------- |
| Address             | 60     | 10 minutes | `DEMO_ADDRESS_RATE_LIMITED` |
| Session (a visitor) | 40     | 10 minutes | `DEMO_SESSION_RATE_LIMITED` |
| Person, every visit | 1,000  | 10 minutes | `DEMO_USER_RATE_LIMITED`    |

Every visitor who picks a persona gets a session of their own, so the
budget that a visitor meets is the one of their session, and one
visitor cannot spend what the others have. For the same reason, in demo
mode a route's own rate limit is counted per session, not per person.
The budget per person is a backstop that keeps the database from
filling up, far above what visitors reach. The tour is about a dozen
writes. A spent budget answers 429, with `Retry-After` and
`retryAfterSeconds` saying when the window ends.

The address is read from `x-forwarded-for`, first entry, then
`x-real-ip` (`clientAddressKey` in `src/server/http/rate-limit.ts`).
Vercel's documentation of its request headers says `x-forwarded-for`
holds the public address of the client and that the platform
overwrites it, and does not forward one a client sent, to prevent
spoofing. That is why the app trusts it there. Off that platform it is
only as good as the proxy in front.

- An IPv6 address counts by its first 64 bits, the block one home or
  device is usually given. An IPv4 address written as IPv6, in either
  form, counts as the IPv4 address. A port and brackets are taken off.
- A request with no address, or something that is not one, counts
  against a single bucket that all such requests share.
- **A CDN or another proxy in front of the platform** changes what this
  sees. The platform then takes the proxy for the client and writes the
  proxy's address into `x-forwarded-for`, so every visitor behind it
  shares the proxy's few buckets, and one busy visitor uses up the
  budget of everyone else behind the same proxy. Keep the demo without
  one, or raise the budget per address.

The counts live in `rate_limit_buckets`, the table of the route limits.
The nightly reset keeps that table, so a reset gives nobody a fresh
allowance.

### What makes a demo person cannot change

The personas are shared by every visitor, so a change to one is a
change for everyone until the nightly reset. In demo mode these are
refused with `DEMO_PERSON_FIXED` and a sentence that says why
(`src/server/demo/persona-guard.ts`, and
`src/server/auth/better-auth/served-endpoints.ts` for sign-in). A
visitor who started as a new customer is not a persona, and keeps every
one of them.

| A visitor as       | Tries to                                               | In demo mode                                                                                                |
| ------------------ | ------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------- |
| An ops admin       | change a persona's roles                               | refused                                                                                                     |
| Any persona        | set up an authenticator, or confirm one                | refused, and told to start as a new customer to try it. Signing in with the persona's own code still works. |
| Any persona        | turn the second factor off, or change the password     | not served at all, in any mode: the endpoints are closed                                                    |
| Any persona        | sign out the other sessions                            | refused: they are other visitors                                                                            |
| A customer persona | remove an address the demo world gave them             | refused: the tour needs "Watched wallet". Adding addresses and removing their own additions still works.    |
| A customer persona | save, send or answer the identity checks of onboarding | refused, and told to start as a new customer to go through it                                               |
| An ops admin       | turn on the emergency stop, or pause a type of event   | allowed, and turned back off on its own (below)                                                             |

An address counts as the world's when it was made by `pnpm demo:seed`
or the last reset: at the time they write to `demo_meta`, or within
five minutes of it. The linked bank accounts are a fixed list, and no
route removes one.

Every other write a persona can make was gone through too. These change
what the next visitor finds, and are left as they are, because they are
what the demo is for and the nightly reset puts them back:

- spending and moving money: deposits, withdrawals, orders, cancelling
  an open order (the world's open limit order among them), conversions;
- adding a withdrawal address, named from the list;
- working the queues as staff: identity reviews, holds, parked
  transfers, orders and conversions stuck at a provider, dead events of
  the outbox;
- the roles of visitors who started as new customers.

### Switches turn themselves back off

A visitor as an ops admin can turn on the emergency stop, or pause a
type of event, and leave. Nothing would settle for anyone until the
nightly reset. So in demo mode a switch that has been on for ten
minutes (`DEMO_SWITCH_LIFETIME_MS`) is turned back off by the next
background run, the scheduled tick or the run after any request, as the
system, with an audit row whose note is `DEMO_TIME_LIMIT`
(`src/server/demo/switches.ts`). The outbox screen says so in one line.

### Nothing a visitor types is kept as free text

Every form and write route that a customer or a visitor can reach, as
a customer or as one of the staff personas, was gone through for fields
that are not a choice from a list or a number. Almost everything is a
choice already: the onboarding answers, the order side and type, the
conversion direction, and every note and reason in the ops console.
What is left:

| Where                                        | Field                                      | Why it is safe                                                                                                                                                                                                                                   |
| -------------------------------------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Add an address (`POST /api/v1/destinations`) | `label`                                    | **Fixed.** In demo mode the name is a choice from a list (`DEMO_DESTINATION_LABELS`), and anything else is refused with `DEMO_LABEL_NOT_OFFERED`. A typed name was kept, and shown to the next visitor as the same persona and in the audit log. |
| Add an address                               | `address`                                  | `0x` and 40 characters from 0 to 9 and a to f. It cannot carry words.                                                                                                                                                                            |
| Every API request                            | the `x-request-id` header                  | **Fixed.** In demo mode the server ignores it and makes its own. It was kept in audit rows, which the ops console shows.                                                                                                                         |
| Every write                                  | the `Idempotency-Key` header               | A version 4 or 7 UUID, hexadecimal only.                                                                                                                                                                                                         |
| Step-up (`POST /api/v1/step-up/verify`)      | `code`                                     | Six digits. Checked, and kept only as the time step it matched.                                                                                                                                                                                  |
| Deposit, withdrawal, order, conversion       | `amount`, `quantity`, `limitPrice`         | Decimal numbers.                                                                                                                                                                                                                                 |
| Deposit, withdrawal                          | `fundingSourceId`, `destinationId`         | Must name one of the caller's own accounts or addresses. Looked up, not kept as sent.                                                                                                                                                            |
| The sandbox of a check                       | the `reference` in the path                | Letters, digits, `_` and `-`, up to 128, and it must name an identity check of the caller's own.                                                                                                                                                 |
| Ids in paths                                 | `orderId`, `holdId`, `userId` and the rest | Looked up. A switch `key` must be one the app knows.                                                                                                                                                                                             |
| Sign-in (`POST /api/auth/sign-in/email`)     | `email`, `password`                        | Compared with the account, never kept. Sign-up is off in demo mode.                                                                                                                                                                              |
| Second factor at sign-in                     | `code`                                     | Six digits.                                                                                                                                                                                                                                      |
| Every sign-in                                | the browser's user agent and address       | Better Auth keeps them on the session row. Nothing in the app shows them, and the nightly reset empties the table.                                                                                                                               |
| Reports of the content security policy       | the report a browser sends                 | Cut to the directive, the origin and the path, 200 characters each, and written to the platform's log. Never kept in the database or shown.                                                                                                      |

The demo's own routes take a persona's key, a choice, or nothing.

### Search engines

`robots.txt` names the landing page as allowed and asks crawlers to
stay out of `/app`, `/ops`, `/demo`, `/api` and `/sign-in`. Those paths
also answer with `X-Robots-Tag: noindex, nofollow` (`next.config.ts`),
for a crawler that follows a link anyway. The sitemap lists the
marketing pages, which today is the landing page alone.

### The build check

`pnpm check:build` runs after `next build`, in CI with demo mode off
and on. It fails when a file the browser loads, or a page prerendered
at build time, holds the personas' password, an authenticator secret
(as text or in base32), the start all those secrets share, or a
persona's email address, and when that output holds a source map or a
development tool. It names the file and what it found, never the value,
and when the list of values cannot be read it stops with a fixed
message. Server code is not checked: the demo's sign-in runs there and
holds the credentials on purpose. The API reference and the generated
client are checked by `src/server/demo/credentials.test.ts`.

## End-to-end tests

Lane D fills this in.
