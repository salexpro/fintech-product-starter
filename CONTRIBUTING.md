# Contributing

How to set up, where code goes, how to write a commit, what to run
before a pull request, and the rules for prose. To report a security
problem, see [SECURITY.md](SECURITY.md) instead.

## Setting up

You need Node 24, pnpm 10 (`corepack enable` sets up the pinned one) and
Docker. The five commands are in the
[README's quickstart](README.md#quickstart). Use `pnpm` and `pnpm exec`,
not npm or npx.

`pnpm i` installs three git hooks:

- **pre-commit** formats and lints the files you staged.
- **commit-msg** checks the message against the rules below.
- **pre-push** runs the leak scan over what the push would publish. It
  reads a private denylist and fails closed without one, so in a fork
  either give it your own list ([`scripts/leak-scan.mjs`](scripts/leak-scan.mjs)
  says where it looks) or remove `.husky/pre-push`.

Do not skip them with `--no-verify`. In CI the leak scan job fails on a
pull request from a fork, since a fork cannot read the list. A
maintainer runs the scan on the branch before it merges.

## Where things go

| Folder                            | Holds                                                                                                                         |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `src/domain`                      | The rules, as pure TypeScript: no framework, no database, no clock                                                            |
| `src/lib`                         | Code that may run in the browser: the typed client, idempotency keys, the step-up flow                                        |
| `src/server`                      | Everything that touches the database, auth or a provider                                                                      |
| `src/app`                         | Pages and route handlers, by area: `(marketing)`, `(auth)`, `(customer)`, `(ops)`, `(demo)` and `api`                         |
| `src/components`                  | The app's own components, built from the UI kit                                                                               |
| `packages/ui`                     | The UI kit, one folder per component with its stories ([its README](packages/ui/README.md))                                   |
| `packages/design-tokens`          | Colour, type, radius, shadow and motion tokens                                                                                |
| `openapi`, `src/lib/api/*.gen.ts` | Generated from the contracts by `pnpm api:generate`. Never edited by hand                                                     |
| `docs`                            | The guides, the runbooks and the decision records                                                                             |
| `scripts`                         | What runs behind `pnpm <script>`                                                                                              |
| `test`                            | Shared setup for the tests, and the end-to-end specs in `test/e2e`. Unit and integration tests sit next to the code they test |

Imports go one way. `src/domain` imports itself, zod and `@noble/hashes`, `src/lib` may
import `src/domain`, and `src/server` may import both. Code that runs in
the browser never reaches `src/server`. ESLint,
[`src/layers.test.ts`](src/layers.test.ts) and a test of every client
module check it, and the reasons are in
[ADR 0001](docs/adr/0001-one-app-with-a-pure-domain.md).

A few rules hold across the layers:

- **Money is a `bigint`** count of minor units, and a decimal string at
  every boundary. Never a float
  ([ADR 0003](docs/adr/0003-money-as-bigint.md)).
- **Money writes go through route handlers**, never server actions.
- **A call that makes a provider act runs from background work**, an
  outbox handler or a sweeper. A route handler reads market data for a
  price and calls no other provider, with one exception: ending a stuck
  order at the broker from the ops console asks the broker in the
  request ([ops.md](docs/ops.md#orders)).
- **A success is shown only after the server answers**
  ([ADR 0012](docs/adr/0012-no-optimistic-ui-for-money.md)).
- **Only `src/server/auth` imports the identity provider**, and in the
  browser only `src/lib/auth/better-auth-client.ts`
  ([ADR 0008](docs/adr/0008-auth-behind-an-adapter.md)).
- **Demo-only code that acts asks `demoMode()` first** and does nothing
  when it is off ([docs/demo.md](docs/demo.md)).
- **Names in code, fixtures and docs are made up**: Acme, the ACUSD
  stablecoin, the made-up symbols and `example.org` addresses.

## Adding something

Each of these has a guide already. Follow it rather than a copy here.

- **A route.** [docs/api.md](docs/api.md#adding-a-route): the contract,
  the handler, `pnpm api:generate`, and the two tests that fail until
  the route is complete. A route a person acts on with a stale copy
  needs [a row version](docs/api.md#rows-that-people-act-on).
- **A flow.** There is no single guide. A flow is the same parts each
  time, and each part has its page:
  - its states as a state machine, in `src/domain/<flow>`, as
    `src/domain/transfers/states.ts` does with
    [`defineStateMachine`](src/domain/shared/state-machine.ts);
  - its journals as posting templates, written as a table first
    ([the ledger](docs/ledger.md#postings-by-flow));
  - its writes through the customer guards
    ([routes for customers](docs/api.md#routes-for-customers));
  - its follow-up work as outbox events and a sweeper
    ([ADR 0006](docs/adr/0006-postgres-outbox.md),
    [ADR 0007](docs/adr/0007-background-work-on-serverless.md));
  - its timeline for the customer
    ([a timeline for the customer](docs/api.md#a-timeline-for-the-customer));
  - a page in `docs/flows`, as [the deposit](docs/flows/deposit.md) has.
- **A provider.** A real adapter for a kind that exists:
  [adding a real adapter](docs/providers/README.md#adding-a-real-adapter).
  A new kind: [how a kind is wired](docs/providers/README.md#how-a-kind-is-wired).
- **An ops screen.** [Adding a screen](docs/ops.md#adding-a-screen), with
  a gate for each action ([gates and actions](docs/ops.md#gates-and-actions)).
- **A migration.** `pnpm db:generate` writes one from the schema.
  Triggers and functions are written by hand, at the end of the migration
  that makes their table or in one of their own, made with
  `pnpm exec drizzle-kit generate --custom --name=<what>`. Never edit a
  migration that has run, and follow expand and contract
  ([ADR 0002](docs/adr/0002-drizzle-and-postgres.md)).
- **A decision.** A new record in `docs/adr`, numbered after the last,
  with its status, the date, the context, the decision and its consequences.

## Commits

Conventional commits, checked by commitlint:

```text
feat(transfers): park a payout that the bank refused twice

Why the change, in plain words. Lines under 100 characters.
```

- The type is one of the conventional ones: `feat`, `fix`, `docs`,
  `test`, `refactor`, `chore`, `ci` and the like.
- The scope is one or more from
  [`commitlint.config.js`](commitlint.config.js), separated by commas:
  `fix(money,ledger): ...`. Add a scope there only when none fits.
- Body lines stay under 100 characters. A body line that starts with a
  word and a colon is read as a trailer, so reword it.
- Small commits, each one green. Do not rewrite a commit once another
  is on top of it.

## Before a pull request

Run what CI runs. [What each check stops](#what-each-check-stops) is
further down.

```bash
pnpm lint
pnpm format:check
pnpm check:prose
pnpm typecheck
pnpm test
pnpm test:integration   # needs Docker
pnpm api:generate && pnpm api:check
pnpm api:breaking       # needs Docker and a fresh origin/main
pnpm db:generate        # must write nothing
pnpm build && pnpm check:build
pnpm test:e2e
pnpm test:e2e:demo      # when the change touches the demo
```

`pnpm test:integration` keeps the ledger in Postgres, and skips the tests
that need a TigerBeetle. CI also runs them with the ledger there, all but
those of the demo, which refuses that store. A container for it takes
2.2 GB of Docker's memory, and one test starts a second one, of 1.6 GB:

```bash
LEDGER_STORE=tigerbeetle pnpm test:integration
```

A test that crashes the app at random names its seed when it fails.
`CRASH_SEEDS=17`, or more of them with commas, makes those runs again. To
use a TigerBeetle that is already running, with cluster id 0, set
`TEST_TIGERBEETLE_ADDRESSES` to its address, such as `127.0.0.1:3001`. One
with `--development` alone is too small for all of the tests.

What those tests hold is in
[the ledger in TigerBeetle](docs/ledger-tigerbeetle.md#where-it-can-be-cut-off).
A change to how a post works, in either store, can also change its speed.
`pnpm ledger:bench` compares the two, on servers it starts itself. Keep its
numbers out of the docs, and put them in the pull request with the machine
it printed.

The end-to-end tests use the TigerBeetle of `docker-compose.yml`, or the one
`E2E_TIGERBEETLE_ADDRESSES` names:

```bash
docker compose --profile tigerbeetle up -d
E2E_LEDGER_STORE=tigerbeetle pnpm test:e2e
```

CI also runs CodeQL, which has no script here. The breaking-change
check compares the API with `origin/main`. In a fork, name the ref of
this repo instead: `pnpm api:breaking --base upstream/main`. To break a
client on purpose, [declare it](docs/api.md#breaking-a-client-on-purpose).

Add `pnpm build-storybook` when you touch `packages/ui`. `pnpm check`
runs lint, types, API drift and both test suites in one go. Commit the
files `pnpm api:generate` and `pnpm db:generate` write together with the
change that caused them.

### What each check stops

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

CI runs every row on each pull request, and the leak scan also runs before
every push. CodeQL also runs weekly. Its findings show in a check that
GitHub adds to the pull request.

### The docs change with it

A pull request that changes what the product does says so in its docs:
the flow's page, [the API](docs/api.md), [the ops console](docs/ops.md)
or a decision record.

## Prose

The rules for docs, comments and interface copy:

- Plain words and short sentences. Say what the code does, not how good
  it is.
- No em dashes and no en dashes. Use a colon, commas or two sentences.
- No claim the repo cannot show: no numbers about speed, no
  superlatives.
- Interface copy says what happened to the money first, then what the
  person can do.

`pnpm check:prose` checks README.md, the other `.md` files at the root
and everything under `docs/`, and fails on:

- an em dash or an en dash, typed or as an HTML entity such as
  `&mdash;`, or two hyphens standing in for one: with a space on each
  side, or after a word at the end of a line;
- one of these words, in any case and with or without its hyphens:
  <!-- hype-words -->
  `battle-tested`, `best-in-class`, `blazing`, `blazingly`,
  `bulletproof`, `cutting-edge`, `effortless`, `effortlessly`,
  `enterprise-grade`, `game-changing`, `next-generation`, `powerful`,
  `production-grade`, `production-ready`, `revolutionary`, `robust`,
  `seamless`, `seamlessly`, `state-of-the-art`, `world-class`;
  <!-- /hype-words -->
- a link to a file in the repo that does not exist, or to a heading the
  file does not have.

Code blocks and inline code are not read for dashes and words. The list
lives in [`scripts/check-prose.mjs`](scripts/check-prose.mjs), and a test
keeps this page in step with it.
