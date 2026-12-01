# Moving the ledger to TigerBeetle

This guide is for a team that has grown out of the Postgres ledger, or
knows from the start that it will. [ADR 0013](adr/0013-ledger-store.md)
says when to make the move and why this starter does not make it by
default. [docs/ledger.md](ledger.md) describes the ledger as it is.

The facts about TigerBeetle below are from its own documentation and
releases, read on 1 December 2026, when the latest version was 0.18.0.
It is not at 1.0 yet and changes often, so check them against the
version you use.

## What TigerBeetle is

- **Two kinds of record.** Accounts and transfers, each with a 128-bit
  id. Amounts are unsigned 128-bit integers in the asset's smallest
  unit.
- **Ledgers and codes.** A `ledger` number groups accounts, one per
  currency or asset, and only accounts on the same ledger can transfer
  to each other directly. A `code` says what kind of account or
  transfer a record is.
- **Pointers, not metadata.** Three integer fields, `user_data_128`,
  `user_data_64` and `user_data_32`, hold pointers into your own
  database, such as a record id. There are no strings and no JSON:
  names, memos and descriptions stay in Postgres.
- **Nothing changes once written.** Accounts and transfers cannot be
  edited or deleted. A mistake is fixed with a correcting transfer.
- **One transfer, one pair.** A transfer moves one amount from one debit
  account to one credit account. Transfers marked as linked, sent in
  one request, succeed or fail together.
- **Balances and limits.** Each account keeps its posted and pending
  debits and credits. The flag `debits_must_not_exceed_credits`, or
  `credits_must_not_exceed_debits`, makes the engine refuse any
  transfer that would cross that line.
- **Two-phase transfers.** A pending transfer reserves an amount. It is
  later posted, in full or in part with the rest released, or voided,
  and only once. If neither happens before its timeout, it expires and
  the amount is released.
- **The id is the idempotency key.** Sending a transfer again answers
  `exists`. The same id with other fields answers an
  `exists_with_different_...` error. After a refusal of a kind that
  TigerBeetle treats as passing, such as not enough funds, the same id
  answers `id_already_failed` from then on.
- **Reads.** Look up accounts and transfers by id, list an account's
  transfers, list an account's past balances (only for accounts created
  with the `history` flag), and query accounts and transfers by ledger,
  code, the user data fields and a time range. Results sort by time.
  There is no SQL, no join and no sum across accounts.
- **Order and safety.** All transfers run one after another on one core,
  with strict serializability. Replicas agree through Viewstamped
  Replication.

## How this ledger maps

| This ledger                                                                                 | In TigerBeetle                                                                                                                                                                                                       |
| ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An asset: USD, ACUSD, each share                                                            | A ledger number. Scales and names stay in the Postgres `assets` table.                                                                                                                                               |
| A balance: account, asset and bucket                                                        | An account whose id is derived from the three. `ledger` is the asset, `code` the bucket, `user_data_128` the customer id.                                                                                            |
| A customer balance never below zero                                                         | `debits_must_not_exceed_credits` on customer accounts and other credit-normal accounts, `credits_must_not_exceed_debits` on debit-normal platform accounts, and no flag on `plat:clearing`, which may go either way. |
| The normal side of an account                                                               | Not stored. The app reads a balance as credits minus debits, or the reverse, from `accountDefinition()`.                                                                                                             |
| A journal                                                                                   | A linked chain of transfers, one per pair of a debit and a credit. Every posting template already pairs up this way. A conversion or a trade, with legs in two assets, is one chain across two ledgers.              |
| `kind` and `reference`                                                                      | `code` and `user_data_128`. Memos stay in Postgres.                                                                                                                                                                  |
| `uniq_hash` and the unique `(kind, reference)`                                              | Transfer ids derived from the kind, the reference and the pair's place in the journal. A repeat answers `exists`, other amounts an error.                                                                            |
| A revert journal                                                                            | Correcting transfers with debit and credit swapped, their ids derived from the original's. Checking that the original was posted becomes a lookup first.                                                             |
| Journals posted together: `mintAccepted`, a fill with its `trade.settled`, a set of reverts | One linked chain.                                                                                                                                                                                                    |
| The `locked` bucket                                                                         | An account of its own, as today. A pending transfer fits a lock that is spent at once, such as a withdrawal or a conversion. It does not fit an order's lock, which many fills spend.                                |
| The `pending` bucket                                                                        | An account of its own. It means money on its way, not TigerBeetle's pending amount.                                                                                                                                  |
| Append-only triggers, the balance cache, `health()`                                         | Built in: TigerBeetle keeps no balance cache that could drift, and its records cannot change. A reconciliation with Postgres takes the place of `health()`.                                                          |
| Locking hot balance rows in a fixed order                                                   | Not needed.                                                                                                                                                                                                          |

## Keeping Postgres and TigerBeetle consistent

Today one Postgres transaction holds the record, its journals, the
transition, the audit row and the outbox event. With TigerBeetle the
ledger write is in another system, so the design changes in six ways.

- **Ids that never change.** Every transfer id is derived from the
  record and the step, the way provider keys already are
  ([ADR 0011](adr/0011-mock-providers-by-default.md)). Ids that are
  random today, such as `order_fills.id` and the ids of transfers,
  orders and conversions, have to be fixed before the first attempt, or
  a retry posts twice.
- **Intent, then ledger, then state.** In a handler the intent is
  already in Postgres: the record and its outbox event. The handler
  posts the step's chain to TigerBeetle, then commits the new state,
  the transition, the audit row and the next event. If that commit
  fails, the outbox runs the handler again and TigerBeetle answers
  `exists` for what it already holds. This is the rule a guest post on
  TigerBeetle's blog calls "write last, read first".
- **One chain per commit point.** What commits together today is posted
  as one linked chain, so it lands in TigerBeetle together.
- **Locks taken in the request.** A withdrawal, an order and a
  conversion lock money in the request today, so a refusal answers 409
  at once. To keep that, the request posts the lock to TigerBeetle
  before its Postgres commit, with an id from the customer, the
  idempotency key and the attempt. If the commit then fails, the lock
  has no record. A lock that is spent at once can be a pending transfer
  with a short timeout, posted by the handler; if it is never posted it
  expires and the money comes back. An order's lock is a move between
  bucket accounts, and the reconciliation releases one whose record
  does not exist.
- **Attempts in ids.** A step that can run again after a refusal, such
  as an unparked late return, needs the attempt number in its ids,
  because a refused id answers `id_already_failed` for good.
- **Reconciliation.** A sweeper reads TigerBeetle's transfers by time
  range, compares them with the records in Postgres, and reports or
  releases what has no partner.

The new failure cases, and what handles each:

| Case                                                 | Handled by                                                                                                                                                    |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money locked in TigerBeetle, the request rolled back | The pending transfer expiring, or the reconciliation                                                                                                          |
| The ledger moved, the Postgres state not committed   | The outbox retrying, made safe by `exists`. Behind a dead event it waits for a requeue, and balances read from TigerBeetle run ahead of the record meanwhile. |
| A retry under a new random id                        | Ids fixed before the first attempt                                                                                                                            |
| `id_already_failed` on a retry after a refusal       | Attempt numbers in ids                                                                                                                                        |
| TigerBeetle unreachable, or a request with no answer | Requests answering 503, handlers retrying with backoff, and an unknown outcome settled by sending the same ids again                                          |
| The client's session evicted                         | A new client sending the same ids again                                                                                                                       |

## What TigerBeetle needs to run

- **Linux in production.** The release notes of 0.17.4 set the minimum
  kernel to 5.11. macOS and Windows are for development only.
- **Six replicas.** That is the recommended production cluster, each
  replica on its own machine and disk. A single replica is for
  development and experiments. The size of a cluster cannot change
  after it is created.
- **Hardware.** A core per replica, ECC memory, at least 6 GiB of RAM per
  machine, and local NVMe storage recommended.
- **A private network.** TigerBeetle has no authentication. Keep it away
  from the public internet, behind a service you run.
- **Few, long-lived clients.** A cluster takes 64 client sessions at once
  by default and evicts the session whose last request is oldest. Each
  process is a session, and serverless platforms start and stop many,
  so post from a long-running service rather than from serverless
  functions.
- **Your own deadlines.** The client retries a request until it gets an
  answer. Put a deadline around each call, as this starter does for
  providers.
- **Containers with care.** The official image needs `io_uring` allowed
  (`seccomp=unconfined` on Docker 25 and later) and memory locking
  (`IPC_LOCK`). The docs prefer running the binary directly.
- **Streaming and metrics.** Change data capture sends transfers to an
  AMQP broker, at least once. Metrics go out over StatsD.
- **Maturity.** The docs say the API is not stable yet, upgrades go
  through stated versions, and the release notes mark some versions to
  skip. Jepsen tested it in 2025; by 0.16.45 every issue it found was
  fixed except the client's endless retries.
- **Hosting.** TigerBeetle runs a managed cloud service. It has no free
  tier and starts with a call with their team.

## What changes in this code

- **`src/server/ledger`.** A ledger port with two adapters. The Postgres
  adapter is today's `post`, balances and `health()`. The TigerBeetle
  adapter maps journals to chains, reads balances, and reconciles.
- **`src/domain/ledger`.** Registries from kind and bucket to code, and a
  check that a journal pairs up. The templates already do.
- **The flows.** Every `post()` call becomes "collect the journals of
  this commit point and post them once", in `src/server/transfers`,
  `src/server/orders`, `src/server/conversions`,
  `src/server/db/persona-fund.ts` and the test helpers.
- **Ids.** Fixed ids for fills, transfers, orders and conversions, with
  migrations.
- **Operations.** A reconciliation sweeper, and runbook sections for
  TigerBeetle being unreachable, orphaned locks, a ledger ahead of its
  record, an evicted session, and reading the ledger without SQL.
- **Tests.** One shared TigerBeetle container, with a ledger offset and
  an id salt per test file, because TigerBeetle has no template
  databases to clone. The ledger contract tests and the random run
  against `createBook()` run against both adapters.

## Sources

TigerBeetle, all read on 1 December 2026:

- [System architecture](https://docs.tigerbeetle.com/coding/system-architecture/)
- [Data modeling](https://docs.tigerbeetle.com/coding/data-modeling/)
- [Two-phase transfers](https://docs.tigerbeetle.com/coding/two-phase-transfers/)
- [Linked events](https://docs.tigerbeetle.com/coding/linked-events/)
- [Currency exchange](https://docs.tigerbeetle.com/coding/recipes/currency-exchange/)
- [Correcting transfers](https://docs.tigerbeetle.com/coding/recipes/correcting-transfers/)
- [Reliable transaction submission](https://docs.tigerbeetle.com/coding/reliable-transaction-submission/)
- [create_transfers results](https://docs.tigerbeetle.com/reference/requests/create_transfers/)
- [Accounts](https://docs.tigerbeetle.com/reference/account/) and
  [transfers](https://docs.tigerbeetle.com/reference/transfer/)
- [Requests](https://docs.tigerbeetle.com/coding/requests/) and
  [query filters](https://docs.tigerbeetle.com/reference/query-filter/)
- [Client sessions](https://docs.tigerbeetle.com/reference/sessions/)
- [Safety](https://docs.tigerbeetle.com/concepts/safety/) and
  [performance](https://docs.tigerbeetle.com/concepts/performance/)
- [Cluster](https://docs.tigerbeetle.com/operating/cluster/),
  [hardware](https://docs.tigerbeetle.com/operating/hardware/),
  [Docker](https://docs.tigerbeetle.com/operating/deploying/docker/),
  [upgrading](https://docs.tigerbeetle.com/operating/upgrading/) and
  [change data capture](https://docs.tigerbeetle.com/operating/cdc/)
- [Release 0.17.4](https://github.com/tigerbeetle/tigerbeetle/releases/tag/0.17.4)
  and [release 0.18.0](https://github.com/tigerbeetle/tigerbeetle/releases/tag/0.18.0)
- [TigerBeetle Cloud](https://tigerbeetle.com/cloud)
- [Jepsen's analysis of TigerBeetle 0.16.11](https://jepsen.io/analyses/tigerbeetle-0.16.11)
- [The write last, read first rule](https://tigerbeetle.com/blog/2025-11-06-the-write-last-read-first-rule/),
  a guest post on TigerBeetle's blog
