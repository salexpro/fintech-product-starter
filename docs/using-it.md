# Making it yours

## On your machine

After [the quickstart](../README.md#quickstart), sign in at `/sign-in`:

| As                        | Opens                | Its code                   |
| ------------------------- | -------------------- | -------------------------- |
| `jordan.lee@example.org`  | `/app`, the customer | `pnpm persona:code jordan` |
| `riley.chen@example.org`  | `/ops`, a reviewer   | `pnpm persona:code riley`  |
| `morgan.diaz@example.org` | `/ops`, an admin     | `pnpm persona:code morgan` |

The seed printed their password. Jordan starts with no money: deposit some at
`/app/deposit`, or run `pnpm persona:fund jordan 250.00`. The API is at
`/api/openapi.json`, and `pnpm storybook` opens the UI kit.

No setting is needed. To change one, copy `.env.example` to `.env.local`.
Background work runs after each write. To run it by hand,
[call the tick](runbooks/stuck-background-work.md#ask-a-run-what-it-did).

The ops queues start empty. For full ones, run
[the demo's world](demo.md#on-your-machine) on a second database.

## Choose the ledger store first

**This is the one choice you cannot change later**: nothing here moves a live
ledger. Postgres is the default, and there a money move commits in one
transaction with its record. TigerBeetle pays off when a few accounts take part
in most of a high volume of transfers.
[ADR 0013](adr/0013-ledger-store.md) has the criteria, and `pnpm ledger:bench`
compares both on your machine.

## Rename the product

- **The name, addresses and author:** [`src/lib/site.ts`](../src/lib/site.ts). Then
  `pnpm api:generate`, since the API document carries the name.
- **The made-up assets,** ACUSD and the shares:
  [`src/domain/money/assets.ts`](../src/domain/money/assets.ts). Some tests name
  them.
- **The mark:** [`acme-mark.svg`](../src/assets/icons/acme-mark.svg), and
  `icon.svg`, `favicon.ico` and `apple-icon.png` in `src/app`. Storybook has its
  own in [`packages/ui/.storybook`](../packages/ui/.storybook).
- **The packages:** `@acme/ui` and `@acme/design-tokens`.
- **The pictures.** `pnpm demo:screens` takes those in
  [`public/screens`](../public/screens) from a running demo. Three are made by
  hand: [the share image](<../src/app/(marketing)/opengraph-image.png>) with its alt
  text, [the film](../public/film) and the picture in the README. The leak scan
  blocks a new picture until you run `pnpm leak-scan --approve-assets`.

## Set up the checks on GitHub

`ci.yml` needs no settings. The other workflows do:

| Name                      | Kind             | For                                                                                                                                                                                          |
| ------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `LEAK_DENYLIST`           | Secret           | Words that must never be published, one per line, such as customer names. Without a list the scan fails in CI, and the pre-push hook only warns ([where it looks](../scripts/leak-scan.mjs)) |
| `GITLEAKS_LICENSE`        | Secret           | The secret scan, if an organization owns the repository. Free from [gitleaks.io](https://gitleaks.io)                                                                                        |
| `SITE_URL`, `CRON_SECRET` | Variable, secret | The smoke tests and the schedule, once there is [a deployment](deploy.md#3-the-settings-of-the-repository)                                                                                   |
| `PERCY_TOKEN`             | Secret           | Optional: visual comparison of the landing page and the UI kit                                                                                                                               |

To do without the leak scan, remove `.husky/pre-push` and the `leak-scan` job in
[`security.yml`](../.github/workflows/security.yml).

## Replace a mock provider with a real one

Write [an adapter](providers/README.md#adding-a-real-adapter) behind the same
port. Keep the mock for development and the tests.

## Switch the identity provider

[Auth0](auth/auth0.md) and [Clerk](auth/clerk.md) have their claim mapping written
and tested. You wire the adapter and set `AUTH_PROVIDER`. Routes, step-up and
tests stay as they are.

## Before you deploy

Demo mode is off unless you turn it on.
[What to change for a real product](deploy.md#what-to-change-for-a-real-product)
has the rest: alerts, a scheduler, backups, limits.

## Delete what you do not need

A flow is a folder in `src/domain`, one in `src/server`, its routes and its
screens. The auth stub you do not use can go too.

The demo sits in folders and files named `demo`. Delete them, then follow the type
errors and a search for `demoMode`. Easy to miss:

- `src/app/@tour` and its slot in the root layout, and the `.demo.tsx` ending in
  `next.config.ts`;
- the demo caps in the money forms (`DemoCapsProvider`) and the code offered in the
  step-up dialog;
- `needsSameTour` in the ops gates;
- the `demo-reset` entry in `vercel.json` and its workflow;
- the `demo_meta`, `demo_journeys` and `demo_webhook_receipts` tables: drop them
  from the schema and run `pnpm db:generate`.

The local seed and the `persona:` scripts need three of those files:
`src/domain/demo/personas.ts`, `src/server/demo/credentials.ts` and
`src/server/demo/where-people-go.ts`. Keep them, and take the demo mode branches out
of the last one, `scripts/db/seed.ts` and `scripts/dev/persona-fund.ts`.
