# 0013: The ledger store is chosen when the app starts

Status: accepted

## Context

The ledger ([ADR 0004](0004-ledger-buckets.md)) keeps journals, entries
and balances in Postgres, the one database of the app
([ADR 0002](0002-drizzle-and-postgres.md)). Every money move commits in
one transaction: the business record, its journals, the state
transition, and any audit row, outbox event and idempotency record.
A refusal, such as a balance that would go below zero, leaves nothing
behind.

[TigerBeetle](https://tigerbeetle.com) is a database built for this one
job. It stores accounts and transfers, keeps double-entry rules and
balance limits in the engine, has two-phase transfers, and is designed
for a high volume of writes on accounts that most transfers touch. It
holds the ledger and nothing else, so an app that uses it still keeps
its users, records, audit log and outbox in a general purpose database
such as Postgres. The choice is where the ledger lives, not which one
database the app has.

That choice is made once, when the app starts, and it holds for every
flow:

- Every flow moves the same balances. A customer's dollars are touched
  by deposits, withdrawals, orders and conversions, so each balance can
  live in only one store.
- A step's postings, such as a trade's two assets, must land together,
  which one store can do and two cannot.
- Moving a live ledger later means rewriting every flow at once and
  importing the whole history, in order, into a store where nothing can
  be edited.

## Decision

- The ledger store is the first choice a team makes with this starter:
  Postgres or TigerBeetle, for the whole app, before it goes live.
- Postgres is the default, and the store of the demo.
- The ledger is written so that the other choice stays open. The
  posting templates are pure functions in `src/domain/ledger`. Every
  journal they build is made of pairs: one debit and one credit of the
  same asset and amount, which is the shape of a TigerBeetle transfer.
  Amounts are `bigint` minor units, which fit TigerBeetle's 128-bit
  amounts, and each asset maps to one TigerBeetle ledger.
- The store is a setting, `LEDGER_STORE`, read when the app starts, as
  `AUTH_PROVIDER` is for sign-in
  ([ADR 0008](0008-auth-behind-an-adapter.md)). The starter has both
  stores, and [ADR 0021](0021-a-register-next-to-tigerbeetle.md) says how
  the one in TigerBeetle works next to Postgres.
  What a team has to bring for TigerBeetle, such as a cluster and a private
  network, is in
  [docs/ledger-tigerbeetle.md](../ledger-tigerbeetle.md#before-you-start-on-it).
  Demo mode refuses it.

## How to choose

Choose TigerBeetle when most of these hold:

- Moving money is the product: a payments platform, a wallet, an
  exchange, a card program. Transfers are many, and a few accounts (a
  settlement account, a fee account) take part in most of them. In
  Postgres the row locks on those accounts set the limit. Many transfers
  between accounts that are not busy are no reason: each journal is
  written to Postgres with either store.
- The volume is expected to grow to that point. Since moving later
  costs a lot, the volume to plan for counts, not only today's.
- The services that write to the ledger run for a long time, in
  containers or on virtual machines, not only as short serverless
  functions.
- The team can run a replicated cluster (TigerBeetle recommends six
  replicas in production) or pay for the managed service, and keep it
  on a private network. TigerBeetle has no authentication of its own.
- The team accepts two systems from the first day, which do not commit
  together. TigerBeetle can have moved money that no record explains yet,
  background work compares the two, and a restore of Postgres needs a
  person.

Choose Postgres when most of these hold:

- The team is small and the volume is modest, now and as planned.
- The app runs on serverless functions.
- A money move should commit together with its business record.
- People need SQL over the ledger for reports, support and runbooks.

The demo is in the second group.

## Alternatives

- **TigerBeetle as the default.** Rejected. The default deployment runs
  on serverless functions
  ([ADR 0007](0007-background-work-on-serverless.md)) and has no private
  network for a cluster, and a small team on that deployment is better
  served by the one-transaction guarantee.
- **Balances in both stores, or a store per flow.** Rejected. The flows
  share balances, so a balance split across two stores has no single
  truth. The register that Postgres keeps next to TigerBeetle is not a
  second ledger: it holds no balance and decides nothing. It does have to
  be compared, and that is part of the price
  ([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).
- **Starting on Postgres and moving when needed.** Possible, but it is
  the costly path: every flow changes at once, and the history has to be
  imported in order. A product that expects the first group above to
  describe it should choose TigerBeetle at the start.
- **A ledger service of our own, in front of Postgres.** The same split
  into two systems, without the guarantees TigerBeetle's engine gives.

## Consequences

- With Postgres, the rules in [docs/ledger.md](../ledger.md) hold as
  they are, and so do the gaps it lists, such as `TRUNCATE`, schema
  changes, and a balance cache that `health()` has to check.
- Hot accounts serialize in Postgres ([ADR 0004](0004-ledger-buckets.md)).
  When that becomes the limit, the first steps are batching and
  splitting the platform account.
- The flows post the journals of each commit point in one call, through the
  port in `src/server/ledger/port.ts`. Behind it are the Postgres adapter and
  the TigerBeetle one. The Postgres adapter writes inside the caller's
  transaction, so with Postgres each commit point's journals still commit
  with its state, and any audit row and outbox event. A record that is
  written in the same commit as its journals, such as a fill, stays there
  with either store: its id is derived from what it is, so a run that
  starts over posts under the same reference.
- The ledger tests that describe behaviour, not Postgres itself, are
  contract tests (`test/contracts/ledger-store.ts`). Both adapters run
  them and the random run against `createBook()`, the TigerBeetle one in
  a CI job of its own against a TigerBeetle container. One journal per
  event and one reversal per journal stay unique constraints in Postgres
  with either store. In TigerBeetle the ids say the same.
- The setting cannot change under a running app. The app records the
  chosen store in the database (`ledger_store`) the first time it starts,
  and does not run if the setting later disagrees. It also refuses
  TigerBeetle for a database that has a ledger in Postgres.

## Sources

TigerBeetle's documentation, read on 1 December 2026 (version 0.18.0):
[system architecture](https://docs.tigerbeetle.com/coding/system-architecture/),
[data modeling](https://docs.tigerbeetle.com/coding/data-modeling/),
[two-phase transfers](https://docs.tigerbeetle.com/coding/two-phase-transfers/),
[linked events](https://docs.tigerbeetle.com/coding/linked-events/),
[cluster](https://docs.tigerbeetle.com/operating/cluster/) and
[performance](https://docs.tigerbeetle.com/concepts/performance/).
