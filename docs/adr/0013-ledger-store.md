# 0013: The ledger stays in Postgres, with a path to TigerBeetle

Status: accepted

## Context

The ledger ([ADR 0004](0004-ledger-buckets.md)) keeps journals, entries
and balances in Postgres, the one database of the app
([ADR 0002](0002-drizzle-and-postgres.md)). Every money move commits in
one transaction: the business record, its journals, the state
transition, the audit row, the outbox event and the idempotency record.
A refusal, such as a balance that would go below zero, leaves nothing
behind.

[TigerBeetle](https://tigerbeetle.com) is a database built for this one
job. It stores accounts and transfers, keeps double-entry rules and
balance limits in the engine, has two-phase transfers, and is designed
for a high volume of writes on accounts that most transfers touch. It
holds the ledger and nothing else, so an app that uses it still keeps
its users, records, audit log and outbox in a general purpose database
such as Postgres. The choice is where the ledger lives, not which one
database the app has. A team starting a money product should know when
TigerBeetle is the better home for the ledger, and this starter should
say so.

## Decision

The starter keeps the ledger in Postgres, and is written so that it can
move:

- The posting templates are pure functions in `src/domain/ledger`.
- Every journal they build is made of pairs: one debit and one credit
  of the same asset and amount. That is the shape of a TigerBeetle
  transfer.
- Amounts are `bigint` minor units, which fit TigerBeetle's 128-bit
  amounts, and each asset maps to one TigerBeetle ledger.

[docs/ledger-tigerbeetle.md](../ledger-tigerbeetle.md) describes the
move: how the model maps, how the two databases stay consistent, what
TigerBeetle needs to run, and what changes in this code.

## When to start with TigerBeetle instead

Start with TigerBeetle when most of these hold:

- Moving money is the product: a payments platform, a wallet, an
  exchange, a card program. Transfers are many, and a few accounts (a
  settlement account, a fee account) take part in most of them. In
  Postgres the row locks on those accounts set the limit.
- The services that write to the ledger run for a long time, in
  containers or on virtual machines, not only as short serverless
  functions.
- The team can run a replicated cluster (TigerBeetle recommends six
  replicas in production) or pay for the managed service, and keep it
  on a private network. TigerBeetle has no authentication of its own.
- The team accepts two systems from the first day: transfer ids chosen
  before the first attempt and stored with the business intent, the
  intent written to Postgres before the transfer is written to
  TigerBeetle, and a reconciliation between them.
- Moving a live ledger later would cost a lot. Transfers in TigerBeetle
  cannot be changed or deleted, and history brought in from elsewhere
  has to be imported in order.

Stay with Postgres when most of these hold:

- The team is small and the volume is modest.
- The app runs on serverless functions.
- A money move should commit together with its business record.
- People need SQL over the ledger for reports, support and runbooks.

This starter is in the second group. A product that grows out of it can
move when the first group starts to describe it.

## Alternatives

- **TigerBeetle as the default.** Rejected for now. The one-transaction
  guarantee would go, the default deployment runs on serverless
  functions ([ADR 0007](0007-background-work-on-serverless.md)) and has
  no private network for a cluster, and the work is three to six weeks.
- **A ledger service of our own, in front of Postgres.** The same split
  into two systems, without the guarantees TigerBeetle's engine gives.

## Consequences

- The rules in [docs/ledger.md](../ledger.md) hold as they are, and so
  do the gaps it lists, such as `TRUNCATE`, schema changes, and a
  balance cache that `health()` has to check.
- Hot accounts serialize ([ADR 0004](0004-ledger-buckets.md)). When that
  becomes the limit, the first steps are batching and splitting the
  platform account; the next is TigerBeetle.
- A later milestone adds a TigerBeetle adapter behind a ledger port.
  Today's ledger integration tests become contract tests, like
  `test/contracts/auth-adapter.ts`, and both adapters run them and the
  random run against `createBook()`, the TigerBeetle one in a CI job of
  its own. Wiring the flows to it is the larger step, and
  [docs/ledger-tigerbeetle.md](../ledger-tigerbeetle.md) lists what it
  needs.

## Sources

TigerBeetle's documentation, read on 1 December 2026 (version 0.18.0):
[system architecture](https://docs.tigerbeetle.com/coding/system-architecture/),
[data modeling](https://docs.tigerbeetle.com/coding/data-modeling/),
[two-phase transfers](https://docs.tigerbeetle.com/coding/two-phase-transfers/),
[linked events](https://docs.tigerbeetle.com/coding/linked-events/),
[cluster](https://docs.tigerbeetle.com/operating/cluster/) and
[performance](https://docs.tigerbeetle.com/concepts/performance/).
