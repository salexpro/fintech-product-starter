# 0013: The ledger store is chosen when the app starts

Status: accepted

Date: 2026-12-01

## Context

The ledger ([ADR 0004](0004-ledger-buckets.md)) is in Postgres, and every money
move commits in one transaction: the record, its journals, the state
transition, the audit row and the outbox event.

[TigerBeetle](https://tigerbeetle.com) is a database for double-entry ledgers
and nothing else, built for many writes on accounts that most transfers touch.
An app that uses it still needs Postgres for its users, records and outbox. So
the question is where the balances live.

It can only be answered once. Deposits, withdrawals, orders and conversions
move the same balances, so each balance lives in one store. Moving a live
ledger later means rewriting every flow at once and importing the history, in
order, into a store where nothing can be edited.

## Decision

- The first choice a team makes with this starter is Postgres or TigerBeetle,
  for the whole app, before it goes live. `LEDGER_STORE` sets it.
- Postgres is the default, and the store of the demo, which refuses the other.
- The app records the choice in the database at its first start
  (`ledger_store`) and does not run if the setting later disagrees. It refuses
  TigerBeetle for a database that already has a ledger.
- Both stores sit behind one port (`src/server/ledger/port.ts`) and pass the
  same contract tests (`test/contracts/ledger-store.ts`). Journals are built as
  pairs of one debit and one credit, which is the shape of a TigerBeetle
  transfer.

## How to choose

Choose TigerBeetle when most of these hold:

- Moving money is the product: a payments platform, a wallet, an exchange, a
  card program. A few accounts, for settlement or fees, take part in most
  transfers, and in Postgres their row locks set the limit. High volume between
  accounts that are not busy is no reason, since each journal is written to
  Postgres with either store.
- You plan for that volume. Moving later is expensive, so plan for the volume
  you expect and not only today's.
- What writes to the ledger runs for a long time, in containers or on virtual
  machines.
- You can run a replicated cluster (six replicas are recommended) on a private
  network, or pay for the managed service. TigerBeetle has no authentication of
  its own.
- You accept two systems that do not commit together. TigerBeetle can have
  moved money that no record explains yet, and a restore of Postgres needs a
  person.

Choose Postgres when most of these hold:

- The team is small and the volume modest, now and as planned.
- The app runs on serverless functions.
- A money move should commit together with its record.
- You want SQL over the ledger for reports, support and runbooks.

Speed alone is no reason yet. The first limit you meet is the outbox, with
either store: one drain gets through 3 to 10 events a second
([ADR 0006](0006-postgres-outbox.md#consequences)).

## Alternatives

- **TigerBeetle as the default.** The default deployment is serverless and has
  no private network for a cluster, and a small team there is better served by
  one transaction.
- **Balances in both, or a store per flow.** The flows share balances, and a
  balance split over two stores has no single truth. The register that Postgres
  keeps next to TigerBeetle holds no balance and decides nothing
  ([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).
- **Start on Postgres and move when needed.** Possible, and the costly path. If
  the first list describes you, choose TigerBeetle at the start.
- **A ledger service of our own in front of Postgres.** The same split into two
  systems without the guarantees of TigerBeetle's engine.

## Consequences

- With Postgres a busy account is a queue. The first steps there are batching
  and splitting the platform account. The rules that hold, and the gaps, are in
  [the ledger](../ledger.md#invariants).
- With TigerBeetle there is a cluster to run, background work that has to run,
  and a second place to look in an incident. What to bring is in
  [the guide](../ledger-tigerbeetle.md#before-you-start-on-it).

Read on 1 December 2026, for version 0.18.0:
[system architecture](https://docs.tigerbeetle.com/coding/system-architecture/),
[data modeling](https://docs.tigerbeetle.com/coding/data-modeling/),
[cluster](https://docs.tigerbeetle.com/operating/cluster/) and
[performance](https://docs.tigerbeetle.com/concepts/performance/).
