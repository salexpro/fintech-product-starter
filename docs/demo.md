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

Lane D fills this in.
