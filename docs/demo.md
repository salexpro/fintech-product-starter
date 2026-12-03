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

Someone already signed in is told who they are, and can carry on or
pick someone else. The page answers 404 outside demo mode, and is not
indexed. The landing page leads with "Try the demo" in demo mode, and
is as before without it.

### Signing in as a persona

`POST /api/demo/sign-in` (`signInAsPersona`) takes `{ "persona":
"jordan" }` and nothing else: any other field is refused, credentials
included. It signs in through Better Auth's own server API, in the two
steps the sign-in form takes: the password, then the authenticator code
for a persona who has one. Better Auth makes the session and the
cookie, so the session is the one the form would give and nothing else
in the app can tell. A session the visitor already had ends first. The
credentials are read on the server from `credentials.ts` and never
leave it.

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
dialogs, and comes above the dimmed page only while a dialog asks for a
one-time code, as step-up does (the `code-prompt` variant in
`globals.css`). The dialog keeps the keyboard then, with the focus in
its code field, so the visitor types the code the panel shows, or
copies it first and pastes it. The copy button steps aside while the
dialog is open, since the dialog does not let anything else be pressed.

### Starting as a new customer

`POST /api/demo/visitors` (`startDemoVisitor`) makes a customer with a
made-up name, such as "Visitor 4821", an address under `example.org`,
the customer role and no verified identity or authenticator, and signs
the visitor in as them at `/app/onboarding`. The password is random,
kept only as Better Auth's hash, and never sent anywhere.

Two caps, in `src/domain/demo/visitors.ts`: one address can start 5 a
day (`DEMO_VISITOR_LIMIT`), and the demo takes 500 a day
(`DEMO_VISITORS_FULL`). A day is a UTC day. The counts are kept in the
rate limit table under `demo.visitors:`, and a refused request counts
for nothing. The visitors go at the nightly reset. The counts do not,
so the caps hold across it.

### The routes

| Route                         | Who may call it                         | Rate limit                            |
| ----------------------------- | --------------------------------------- | ------------------------------------- |
| `POST /api/demo/sign-in`      | Anyone                                  | 10 a minute per address               |
| `POST /api/demo/visitors`     | Anyone                                  | 10 a minute per address, and the caps |
| `GET /api/demo/authenticator` | A demo person with an authenticator app | 300 a minute per person               |

Each one is wrapped by `demoOnly` (`src/server/demo/route-guard.ts`).
Outside demo mode it answers 404 before anything else: no session is
read, nothing is counted, and the body is not looked at. In demo mode
it refuses a write a browser sent from another site, so a page
elsewhere cannot sign a visitor in behind their back.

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

Every visitor who picks Jordan is the same Jordan. Two things follow:

- A code works once (see [step-up.md](step-up.md)). If another visitor
  used Jordan's code first, the dialog says it is not right: wait for
  the next one, which the panel shows.
- What one visitor does as Jordan, every visitor as Jordan sees. Signing
  out Jordan's other sessions signs out every other visitor who is Jordan.

### Where it lives

| File                                | What it does                                    |
| ----------------------------------- | ----------------------------------------------- |
| `src/app/(demo)/demo/page.tsx`      | The page                                        |
| `src/components/demo/`              | Its buttons, the tour, the panel and the banner |
| `src/app/api/demo/`                 | The three routes                                |
| `src/server/http/contracts/demo.ts` | Their contracts                                 |
| `src/server/demo/sign-in.ts`        | Signing in through Better Auth's server API     |
| `src/server/demo/authenticator.ts`  | The code of a persona's app                     |
| `src/server/demo/visitor.ts`        | A new customer, within the caps                 |
| `src/server/demo/route-guard.ts`    | 404 outside demo mode, and the same-site check  |
| `src/domain/demo/visitors.ts`       | The caps and the refusal codes                  |

## The demo world and its reset

Lane B fills this in.

## Guard rails

Lane C fills this in.

## End-to-end tests

Lane D fills this in.
