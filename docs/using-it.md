# Making it yours

How to run it on your machine, and what to change, in this order, when
you build your own product on it.

## On your machine

The five commands are in the [README](../README.md#quickstart). They
give you:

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

`pnpm db:seed` adds the seven people only to a database on this machine
(localhost, 127.0.0.1 or ::1). Pointed anywhere else, it writes the
reference data alone and says so, and in demo mode it does not run.

The defaults work for local development. Copy `.env.example` to
`.env.local` to change a setting. Background work runs after each write.
To run it by hand, set `CRON_SECRET` in `.env.local` and call the tick
as [the runbook](runbooks/stuck-background-work.md#ask-a-run-what-it-did)
shows.

On a plain local database the ops queues are empty, and the demo page
is off. To see the demo world on this machine, make a new database,
migrate it, run `pnpm demo:seed` on it and start the app, all with the
settings demo mode needs: [demo mode](demo.md#setting-up-and-by-hand)
has the commands. A deployment sets itself up instead:
[deploying](deploy.md) has the steps, and no script runs against it.

## Choose the ledger store first

`LEDGER_STORE` is `postgres` unless you say otherwise, and there a money
move commits with its record. If a few accounts will take part in most of
your transfers, and there will be many, read
[ADR 0013](adr/0013-ledger-store.md) before you build on it. It says when
TigerBeetle is the better choice.
[The ledger in TigerBeetle](ledger-tigerbeetle.md) says what you need for
it and what can go wrong between two databases, and `pnpm ledger:bench`
compares the two on your machine. Nothing here moves a live ledger later.

## Rename the product

`siteConfig` in [`src/lib/site.ts`](../src/lib/site.ts) holds the name,
the brand, the addresses and the author the landing page names in demo
mode. The API document has the name in it, so run `pnpm api:generate` after.
The made-up assets are in
[`src/domain/money/assets.ts`](../src/domain/money/assets.ts), and some tests
name them too. The UI kit and the tokens are `@acme/ui` and
`@acme/design-tokens`.

The mark with the A is [`acme-mark.svg`](../src/assets/icons/acme-mark.svg),
and once more for the tab of a browser: `icon.svg`, `favicon.ico` and
`apple-icon.png` in `src/app`. The Storybook has a mark, a name and a link of
its own in [`packages/ui/.storybook`](../packages/ui/.storybook).

The pictures show Acme, so make them again once your product looks like
yours. `pnpm demo:screens` takes those of the landing page from a demo that
is running, into [`public/screens`](../public/screens). No script makes the
others: the share image
[`opengraph-image.png`](<../src/app/(marketing)/opengraph-image.png>) with
its alt text next to it, the film and its still in
[`public/film`](../public/film), and the picture at the top of the README.
The leak scan stops a new picture until you approve it, with
`pnpm leak-scan --approve-assets`.

## Set up the checks on GitHub

`ci.yml` needs no settings. The other workflows read these from the settings
of your repository:

- a **secret** `LEAK_DENYLIST`: words that must never be published, one on
  each line, such as the names of your customers. The leak scan fails
  without a list, in CI and before each push
  ([where it looks](../scripts/leak-scan.mjs)). If you want none, remove
  `.husky/pre-push` and the `leak-scan` job in
  [`security.yml`](../.github/workflows/security.yml).
- a **secret** `GITLEAKS_LICENSE`, if an organization owns the repository. The
  secret scan asks for one there. The key is free, from
  [gitleaks.io](https://gitleaks.io).
- a **variable** `SITE_URL` and a **secret** `CRON_SECRET`, once there is a
  deployment. Until then the smoke tests are skipped, and so are the workflows
  that call the app on a schedule
  ([deploying](deploy.md#3-the-settings-of-the-repository)).
- a **secret** `PERCY_TOKEN`, if you want pictures of the landing page and
  the UI kit compared after each push. Without it that job only warns.

## Replace a mock provider with a real one

Write an adapter behind the same port and keep the promises the mock
keeps: [adding a real adapter](providers/README.md#adding-a-real-adapter).
The mock stays for development and the tests.

## Switch the identity provider

Set `AUTH_PROVIDER` and wire the adapter: [Auth0](auth/auth0.md) or
[Clerk](auth/clerk.md). Their claim mapping is written and tested, and the
routes, the step-up guard and the tests do not change.

## Have somebody told

Set `ALERTS_PROVIDER` to `webhook` with the address of your team's chat,
and give `HEARTBEAT_URL` a service that expects a call after every
scheduled run ([alerts](alerts.md#setting-it-up)).

## Keep demo mode off

It is off unless `DEMO_MODE` is `on`. With it off, every demo route
answers 404, the banner is gone and the demo scripts refuse to run. Remove
the `/api/cron/demo-reset` entry from `vercel.json`, and
[deploying](deploy.md) says what else a real deployment changes.
`pnpm db:seed` adds the demo people only to a database on this machine or
in demo mode, and `pnpm persona:fund` runs only there.

## Delete what you do not need

Each flow is a folder in `src/domain`, one in `src/server`, its routes and
its screens. The auth stubs you do not use go too.

The demo's own modules sit in folders and files named `demo`, and those
that act ask `demoMode()` first. Search for `demoMode` and for imports from
a `demo` folder or file to find each place that calls in, and remove the
calls along with the folders. These are examples, not the whole list: the
root layout and the slot of the tour in it (`src/app/@tour`), the pages that
end in `.demo.tsx` (`next.config.ts`), the landing page, the app shell and
the two area layouts (the banner, and the caps in the money forms' hints),
the demo's codes in the step-up dialog,
`AppProviders` with `DemoCapsProvider`, `StepUpProvider`, the money forms,
the sign-in, security and withdraw pages, the redirect to `/demo` in the
proxy and the page access check, the settings check in
`src/server/env.ts`, Better Auth's settings and its served endpoints, the
demo limits in `defineRoute`, the problem codes in `problem.ts`,
`contract.ts` and the contracts index, the switches and the event errors in
the ops console and background work, `/api/version`, the step-up check, the
schema index and the scripts.

The `demo_meta` table goes with a migration of its own: drop it from the
schema and run `pnpm db:generate`.

To keep the local seed and the `persona:` scripts, first take the demo
branch out of `src/server/demo/where-people-go.ts` (its demo mode case and
`demoDatabaseRefusal`) and out of the two scripts that call it. They then
need only `src/domain/demo/personas.ts`, `src/server/demo/credentials.ts`
and `where-people-go.ts` itself: keep those three and move them out of the
`demo` folders, or keep them where they are.
