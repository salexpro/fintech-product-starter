# Choosing TigerBeetle for the ledger

Which database holds the ledger is chosen once, when the app starts,
and the choice holds for every flow. Postgres is the default.
[ADR 0013](adr/0013-ledger-store.md) says how to choose, and
[docs/ledger.md](ledger.md) describes the Postgres ledger.

This guide is for a team that chooses TigerBeetle: what the choice
means for the design, what TigerBeetle needs to run, and what changes in
this code. A team that moves a live Postgres ledger later needs all of
it, plus a one-time import of the history, in order. That is the costly
path, which is why the choice belongs at the start.

## What is built, and where it differs from this guide

The adapter that posts and reads is there
(`src/server/ledger/tigerbeetle`), and so is the job that gives back the
lock of a lost request and lists every other difference. Every flow, route
and action of the ops console runs on it in the tests
([how to run them](../CONTRIBUTING.md#before-a-pull-request)), with commits
lost at every step. The app starts on it with the
[settings](#before-you-start-on-it) below, but for the demo, which refuses it.
Until this guide is written anew, these points of the code replace what it says
further down:

- **Postgres keeps a register.** `ledger_journals` and `ledger_entries`
  stay, with either store. With TigerBeetle they hold no balance and
  refuse nothing for lack of funds, and a trigger refuses every row of
  `ledger_balances`. The price is that each journal still writes to
  Postgres.
- **Ids are worked out, not stored.** Those of accounts and transfers are
  hashes of what they name (`ids.ts`), so there is no account map and no
  table of transfer ids. A run that starts over sends the same ids.
- **A refused id gets a successor.** The next one is sent only once the
  one before it has answered `id_already_failed`, so two of them never both
  exist, and a request may be sent again under the same key.
- **The register is the table of claims.** Its unique `(kind, reference)`
  lets one transaction own a lock.
- **Every post takes a turn of its record.** A run can lose its Postgres
  transaction while its chain is still on its way, and the next run may
  decide something else: to give back a withdrawal that the first one
  settles. Only one of the two lands. The posts about a transfer, an order
  or a conversion are numbered, and Postgres counts those that committed
  (`ledger_turns`). A chain starts with a transfer of nothing, whose id is
  made of the record and the next number (`turns.ts`), and TigerBeetle takes
  an id once. A run that finds its number taken reads what was posted under
  it. If that is part of what it decided too, it takes that over and posts
  the rest under the number after. If not, it throws `LedgerAheadError` and
  posts nothing, until the first decision is made again. Every change of
  state takes a number, also one that moves nothing, such as to send a
  payout or to have the bank asked on. It rules out others that do.
- **Background work compares the two**, and there is no table of claims for
  locks. The sweeper `ledger.tigerbeetle` (`sweeper.ts`) reads what
  TigerBeetle wrote since its last run, and what the turns say was posted,
  and writes down each journal the two do not agree on
  (`ledger_differences`). The only thing it puts right is the lock of a
  lost request (`release.ts`). First it writes the lock in the register and
  takes its turn, as the request would have, and commits. From then on that
  request answers 409 `IDEMPOTENCY_CONFLICT`. Then it posts the journal
  that undoes the lock. It leaves out a lock whose record was decided about
  since, and it gives back none when there are more than five at once: then
  Postgres most likely went back to a backup.
  [The runbook](runbooks/tigerbeetle.md) says what to do.
- **One chain is one request.** A post of more legs than TigerBeetle takes
  in one, 8,189 by default with the one that takes the turn, is refused
  whole.
- **A copy of the database is refused.** `ledger_store` names the database
  it was written in, so a copy made from a dump cannot move the money of the
  first one. A copy of the server's own files has the same name, and is not
  noticed.

The turns say what lands in the ledger, not what a provider does. So the run
of a payout, an order or a conversion that is not the first takes the next
turn before it asks the provider again (`leftByLostRun` in
`src/server/ledger/post.ts`). The run before may have been refused and have
given the money back, and only TigerBeetle has that. If it is there, the
record ends and the provider is not asked. If it is still on its way, it is
too late to land. A deposit that was refused has moved nothing, so its post is
an empty turn, and the bank may take it the next time.

In any other step a run that is not the first asks again where the record
stands. Mostly it hears the same and makes the same decision, with its reason.
When it does not, and TigerBeetle has the end of the record, the record gets
that end: a transfer that was given back ends as `failed` with the reason
`ENDED_BY_LOST_RUN`, or as `returned` when it had settled, and a conversion
ends as `confirmed` or `failed`. TigerBeetle knows what became of the money,
and not why.

What is left of a provider that changes its mind:

- **It took a hand-over and refuses it under the same key later.** A payout
  and a deposit are parked for a person. An order is rejected and its money
  given back, although the broker may hold it, and so is a conversion with
  the ledger in Postgres. In TigerBeetle the ledger has that the issuer took
  it, so the event of the conversion dies instead. The ports of the broker and
  the issuer do not allow this
  ([the key of a call](providers/README.md#the-idempotency-key-of-a-call)).
- **The broker takes back a fill or an end that it told of,** and the run that
  heard of it was lost. The event of the order dies, and nobody can finish the
  order in the app: the ledger does not have the price of a fill, or whether an
  order was cancelled or ran out. The port says that the list of fills only
  grows and that an end is final. An adapter for a broker that does otherwise
  has to see to it.
- **The bank or the issuer says that a transfer or a conversion went through,
  after it said that it did not.** The first answer stands, also when the run
  that heard it was lost. In Postgres nothing is left of a lost run, so there
  the second answer stands. A high severity row in the audit log names the
  record (`transfers.transfer.ended_by_lost_run`,
  `conversions.conversion.ended_by_lost_run`), because the money at the
  provider is then not where the record says.

What people see of `LedgerAheadError`:

- **Staff** who decide about such a record get 409 `LEDGER_AHEAD`. The
  detail says what became of the money, and which decision to make again.
- **A customer** never gets it. A request that comes again under its key, for
  something else, is told that the key is spent.
- **In background work** the event is tried again, which ends it but for the
  cases above. An event that dies all the same has the error on its page in the
  outbox (`/ops/outbox`) and in the `outbox.event.dead` row of the audit log,
  with the id of the record and the kinds of the journals. The later events of
  the record wait behind it.

## Before you start on it

Set `LEDGER_STORE=tigerbeetle`, `TIGERBEETLE_ADDRESSES` and
`TIGERBEETLE_CLUSTER_ID`, on an empty database. The choice is for good. What
the code cannot bring, and you have to:

- **A replicated cluster, or the managed service.** One replica alone loses
  the ledger with its disk. See
  [what it needs to run](#what-tigerbeetle-needs-to-run). Format every data
  file without `--development` and with the same cluster id, one you chose: 0
  is for tests. The TigerBeetle in `docker-compose.yml` is for a laptop.
- **TigerBeetle 0.18.1 or newer.** The client in `package.json` cannot be
  newer than the server.
- **A private network.** TigerBeetle has no sign-in. Whoever reaches its port
  can move all the money, so only the app and its scripts may.
- **Processes that run for long.** Each one is a client with a session. A
  platform that starts one for each request runs out of sessions.
- **Few of them.** A replica answers 32 clients at a time, and one more waits
  without a word. The app opens one for each process, and so does every
  script.
- **The schedule for background work.** Something has to call
  `/api/cron/tick` every minute or so. It gives back the money that a lost
  request locked and compares the two databases. A request can start a short
  run of it too, but do not rely on that.
- **Backups of both, and a plan for a restore.** TigerBeetle cannot go back in
  time with Postgres. After a restore of Postgres it knows of money that
  Postgres has forgotten, and a person goes through that by hand
  ([the runbook](runbooks/tigerbeetle.md#postgres-was-restored-from-a-backup)).
  Use synchronous replication for Postgres if you can. Then a failover loses
  nothing. After any failover no lock is given back until somebody runs
  `pnpm ledger:compare --give-back`.
- **Somebody who is told.** Watch `/api/health`, which answers 503 with
  `"ledger": "unreachable"` within two seconds when TigerBeetle does not
  answer, and the `stuck` of each run of background work.

## One ledger, two databases

Journals, entries and balances live in one place or the other, never in
both, and no flow uses a different store from the others. With
TigerBeetle, the tables `ledger_journals`, `ledger_entries` and
`ledger_balances` go away, and balances are read from TigerBeetle alone.
`ledger_accounts` gives way to a smaller table that maps an account,
asset and bucket to its TigerBeetle account id.

The app still needs Postgres for everything TigerBeetle cannot hold.
TigerBeetle stores accounts and transfers made of integers, and nothing
else. Users and sign-in sessions, customers, identity checks, the
records of transfers, orders and conversions with their states, the
audit log, the outbox, idempotency records, the account map, the
transfer ids chosen for each step, names, and memos on the records they
describe stay in Postgres. TigerBeetle's own docs describe this split: TigerBeetle in
the hot path of money moves, next to a general purpose database for
everything else. So the question this guide answers is not which
database the app uses, but where its ledger lives.

## Version

The facts about TigerBeetle below are from its own documentation,
source and releases, read on 1 December 2026, when the latest version
was 0.18.0. It is not at 1.0 yet and changes often, so check them
against the version you use.

## What TigerBeetle is

- **Two kinds of record.** Accounts and transfers, each with a 128-bit
  id. Amounts are unsigned 128-bit integers in the asset's smallest
  unit.
- **Ledgers and codes.** A `ledger` number groups accounts, one per
  currency or asset, and only accounts on the same ledger can transfer
  to each other directly. A `code` says what kind of account or
  transfer a record is.
- **Pointers, not metadata.** Three integer fields, `user_data_128`,
  `user_data_64` and `user_data_32`, hold whatever the app chooses,
  such as a pointer to a record in your own database. There are no
  strings and no JSON: names, memos and descriptions stay in Postgres.
- **Nothing changes once written.** Accounts and transfers cannot be
  edited or deleted. A mistake is fixed with a correcting transfer.
- **One transfer, one pair.** A transfer moves one amount from one debit
  account to one credit account. Transfers marked as linked, sent in
  one request, succeed or fail together: if one of them answers
  anything other than `created`, the others answer
  `linked_event_failed` and none is written.
- **Balances and limits.** Each account keeps its posted and pending
  debits and credits. The flag `debits_must_not_exceed_credits`, or
  `credits_must_not_exceed_debits`, makes the engine refuse any
  transfer that would cross that line.
- **Two-phase transfers.** A pending transfer reserves an amount. It is
  later posted, in full or in part with the rest released, or voided,
  and only once. If neither happens before its timeout, it expires and
  the amount is released.
- **The id is the idempotency key.** Sending the same transfer again
  answers `exists`. The same id with other fields answers an
  `exists_with_different_...` error. After a refusal TigerBeetle calls
  transient, such as not enough funds, the same id answers
  `id_already_failed` from then on.
- **A chain sent again.** `exists` is not `created`, so it breaks a
  chain like any other answer. A linked chain that TigerBeetle already
  holds answers `exists` for its first transfer and
  `linked_event_failed` for the rest.
- **Ids that increase.** TigerBeetle recommends ids that increase over
  time, and its clients include an `id()` function that makes them.
  Random ids, which hashes are in effect, have much lower throughput.
- **Reads.** Look up accounts and transfers by id, list an account's
  transfers, list an account's past balances (only for accounts created
  with the `history` flag), and query accounts and transfers by ledger,
  code, the user data fields and a time range. Results sort by time.
  There is no SQL, no join and no sum across accounts.
- **Order and safety.** All transfers run one after another on one core,
  with strict serializability. Replicas agree through Viewstamped
  Replication.

## How this ledger maps

| This ledger                                                                                 | In TigerBeetle                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An asset: USD, ACUSD, each share                                                            | A ledger number, from the table in `src/domain/ledger/codes.ts`. TigerBeetle has no record for a ledger, only the number on each account and transfer, so the scale and name stay in `src/domain/money/assets.ts`. The Postgres `assets` table keeps mirroring the list so other tables can point at an asset.                                                                                |
| A balance: account, asset and bucket                                                        | An account, created before its first transfer, with an id chosen and stored in the Postgres account map before it is created. `ledger` is the asset, `code` the bucket, `user_data_128` the customer id. The app caches the map, because TigerBeetle advises that starting a transfer should not require fetching metadata from the general purpose database.                                 |
| A customer balance never below zero                                                         | `debits_must_not_exceed_credits` on customer accounts and other credit-normal accounts, `credits_must_not_exceed_debits` on debit-normal platform accounts, and no flag on `plat:clearing`, which may go either way.                                                                                                                                                                          |
| The normal side of an account                                                               | Not stored. The app reads a balance as credits minus debits, or the reverse, from `accountDefinition()`.                                                                                                                                                                                                                                                                                      |
| A journal                                                                                   | A linked chain of transfers, one per pair of a debit and a credit. Every posting template already pairs up this way. A conversion or a trade, with legs in two assets, is one chain across two ledgers.                                                                                                                                                                                       |
| `kind` and `reference`                                                                      | `code` and `user_data_128`. Memos stay in Postgres. Every reference this code posts under is a UUID.                                                                                                                                                                                                                                                                                          |
| `uniq_hash` and the unique `(kind, reference)`                                              | Transfer ids chosen before the first attempt and stored in Postgres with the step: one id from `id()` for each transfer in the step's chain. A chain sent again answers as above, and the adapter reads that answer as a replay. TigerBeetle has no unique key on `code` and `user_data_128`, so one journal per event is kept by a unique constraint on the Postgres rows that hold the ids. |
| A revert journal                                                                            | Correcting transfers with debit and credit swapped, with ids of their own, chosen and stored the same way. Checking that the original was posted becomes a lookup first, and one reversal per journal is kept by a unique constraint in Postgres.                                                                                                                                             |
| Journals posted together: `mintAccepted`, a fill with its `trade.settled`, a set of reverts | One linked chain.                                                                                                                                                                                                                                                                                                                                                                             |
| The `locked` bucket                                                                         | An account of its own, as today, and a lock is a transfer into it. A pending transfer with a timeout does not fit any lock here: see locks taken in the request, below.                                                                                                                                                                                                                       |
| The `pending` bucket                                                                        | An account of its own. It means money on its way, not TigerBeetle's pending amount.                                                                                                                                                                                                                                                                                                           |
| Append-only triggers, the balance cache, `health()`                                         | Built in: each account keeps its own totals, only transfers change them, and records cannot be edited. A reconciliation with Postgres takes the place of `health()`.                                                                                                                                                                                                                          |
| Locking hot balance rows in a fixed order                                                   | Not needed.                                                                                                                                                                                                                                                                                                                                                                                   |

## Keeping Postgres and TigerBeetle consistent

With the Postgres store, one transaction holds the record, its
journals, the transition, and any audit row and outbox event. With
TigerBeetle the ledger write is in another system, so the design
changes in nine ways.

- **Ids chosen with the intent.** Every transfer id is chosen before the
  first attempt and stored in Postgres with the record or the step it
  belongs to, so every retry sends the same id. Provider keys reach the
  same end today by being derived from the record and the step
  ([ADR 0011](adr/0011-mock-providers-by-default.md)). Ledger ids are
  stored instead, because they come from `id()`, one for each transfer,
  so they increase over time. There are two exceptions, where nothing in
  Postgres holds the ids when a retry starts over. One is a lock taken in
  the request, below. The other is a record created in the same commit as
  its journals, such as a fill. The fill's own id is derived from its
  order and the broker's id for it (`src/server/db/record-id.ts`), so its
  transfer ids are derived from that one.
- **Accounts first.** TigerBeetle refuses a transfer to an account that
  does not exist (`debit_account_not_found`, `credit_account_not_found`),
  and that refusal is transient, so the transfer's id is spent. Choose
  and store each account's id in the account map first, then create the
  account when its customer or asset is set up, or in a
  `create_accounts` request sent just before the transfers. Since the
  id is stored, sending the account again answers `exists`, which is
  harmless here.
- **Intent, then ledger, then state.** In a handler the intent is
  already in Postgres: the record and its outbox event. The handler
  posts the step's chain to TigerBeetle, then commits the new state,
  the transition, and any audit row and next event. If that commit
  fails, the outbox runs the handler again. TigerBeetle answers
  `exists` for the first transfer of the chain and `linked_event_failed`
  for the rest; the adapter reads that as a replay, and can confirm it
  with `lookup_transfers`. This is the rule a guest post on
  TigerBeetle's blog calls "write last, read first".
- **One chain per commit point.** What commits together today is posted
  as one linked chain, so it lands in TigerBeetle together.
- **Locks taken in the request.** A withdrawal, an order and a
  conversion lock money in the request today, so a refusal answers 409
  at once. To keep that, the request posts the lock to TigerBeetle
  before its Postgres commit, with an id derived from the customer, the
  route and the idempotency key, since keys are unique per route
  ([ADR 0005](adr/0005-four-layer-idempotency.md)). That id is derived rather than taken from
  `id()`, because nothing in Postgres holds it yet when the client sends
  the request again. A refused lock spends that id. Today the client
  keeps its key after a refusal and may send the same request again, so
  when a lock answers `id_already_failed`, the request answers 409
  `IDEMPOTENCY_CONFLICT`: the client then drops the key, and the next
  submit goes through under a new one. If the commit fails after the
  lock is written, the lock has no record. The record's id is derived
  too, from its table, the customer and the key (`requestRecordId`),
  because the lock carries it in `user_data_128`: a retry has to send
  identical fields, or TigerBeetle answers
  `exists_with_different_user_data_128` instead of `exists`.
- **Releasing a lock with no record.** The reconciliation may release
  one, but never by age alone. A slow request could commit after the
  release, and a retry would get `exists` for a lock that is gone, so
  either would pay out money that nothing holds. Postgres decides
  instead. The reconciliation first inserts the lock's id in a table of
  claims and commits, then releases the lock under an id stored with
  that claim. A request inserts the same lock id in the transaction that
  creates its record, so only one of the two can win. If the
  reconciliation won, the request answers 409 `IDEMPOTENCY_CONFLICT` and
  the client takes a new key. Claims are never purged.
- **No timeout on a lock.** A pending transfer with a timeout looks like
  a lock that cleans up after itself, and here it would lose money. A
  withdrawal stays locked through a review by staff, the Travel Rule
  exchange and the bank, which can take days, and a parked one waits for
  a person. If its lock expired after the bank took the payout, the
  customer could spend money that is already leaving. A conversion waits
  for the chain in the same way, and an order's lock is spent by many
  fills, where a pending transfer is posted once. So every lock is a
  move between bucket accounts, as today, and only a step of the flow or
  the reconciliation gives it back.
- **New ids for a new attempt.** A step that can run again after a
  refusal, such as an unparked late return, gets new ids, chosen and
  stored for that attempt, because a refused id answers
  `id_already_failed` for good.
- **Reconciliation.** A sweeper reads TigerBeetle's transfers by time
  range, compares them with the records in Postgres, and reports or
  releases what has no partner.

The new failure cases, and what handles each:

| Case                                                 | Handled by                                                                                                                                                                                                                |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Money locked in TigerBeetle, the request rolled back | The reconciliation, which claims the lock's id in Postgres and then releases it                                                                                                                                           |
| The ledger moved, the Postgres state not committed   | The outbox retrying, with `exists` on the first transfer read as a replay. Behind a dead event it waits for a requeue, and balances read from TigerBeetle run ahead of the record meanwhile.                              |
| A retry under a new random id                        | Ids chosen before the first attempt and stored with the intent                                                                                                                                                            |
| A transfer to an account not created yet             | Accounts created first                                                                                                                                                                                                    |
| `id_already_failed` on a retry after a refusal       | New ids stored for each attempt, and in a request, 409 `IDEMPOTENCY_CONFLICT` so the client uses a new key                                                                                                                |
| TigerBeetle unreachable, or a request with no answer | Requests answering 503, handlers retrying with backoff, and an unknown outcome settled by closing the stuck client and sending the same ids again through a new one, because a client has one request in flight at a time |
| The client's session evicted                         | A new client sending the same ids again                                                                                                                                                                                   |

## What TigerBeetle needs to run

- **Linux in production.** TigerBeetle's site names Linux as the
  platform to run it on in production, and the release notes of 0.17.4
  set the minimum kernel to 5.11. Use the macOS and Windows builds for
  development.
- **Six replicas.** That is the usual production cluster, each replica
  on its own machine and disk. The Start page runs a single replica,
  which has no high availability but suits experiments. The replica
  count is set when each data file is formatted, and the docs describe
  no way to change it.
- **Hardware.** A single core per replica, ECC memory, at least 6 GiB of
  RAM per machine with 16 to 32 GiB or more recommended for the cache of
  each replica, and local NVMe storage recommended.
- **A private network.** TigerBeetle has no authentication. Keep it away
  from the public internet, behind a service you run.
- **Few, long-lived clients.** A replica answers 32 connected clients at
  a time as it starts by default, and 8 with `--development`. One more is
  not refused: it waits with no answer until another leaves. A cluster
  keeps 64 sessions, those of clients that have left too, and a new one
  evicts the session whose last request is oldest. Each
  client starts a session of its own, and serverless platforms start
  and stop many processes, each with its own client, so post from a
  long-running service rather than from serverless functions.
- **Full requests.** Throughput comes from batching: one request holds up
  to 8,189 transfers by default, and a client has one request in flight
  at a time. A handler here posts one small chain, so a client for each
  handler would send tiny requests and lose most of the speed. Let all
  the handlers of a process share one client, which groups what they
  send while it waits for the last answer. A drain of the outbox runs
  its events one at a time today, so this needs many drains or parallel
  handlers in one process.
- **Your own deadlines.** The client retries a request until it gets an
  answer. Put a deadline around each call, as this starter does for
  providers. A session has at most one request in flight, so after a
  deadline a retry on the same client waits behind the one with no
  answer. Close that client, since it keeps retrying and holding a
  session until it is closed, and settle the outcome through a new one.
  Closing a client that handlers share leaves every request on it with
  an unknown outcome, so each of them sends its own ids again.
- **Containers with care.** The docs do not recommend Docker and suggest
  running the binary directly. In a container it needs `io_uring`
  allowed (`seccomp=unconfined` on Docker 25 and later), and it may
  need memory locking (`--cap-add IPC_LOCK`), which the docs raise for
  Docker on macOS.
- **Streaming and metrics.** Change data capture sends transfers to an
  AMQP broker, at least once. Metrics go out over StatsD.
- **Maturity.** The docs say the API is not guaranteed to be fully
  stable yet, upgrades go through stated versions, and the changelog
  advises skipping some versions, such as 0.17.6 and 0.17.7. Jepsen
  tested 0.16.11 in 2025 and reported that by 0.16.45 TigerBeetle had
  addressed every issue it found except the client's indefinite
  retries.
- **Hosting.** TigerBeetle runs a managed cloud service. Plans start at
  $2,048 a month per cluster on an annual subscription, and signing up
  starts with a call with their team.

## What changes in this code

The store is a setting, `LEDGER_STORE`, read when the app starts
([ADR 0013](adr/0013-ledger-store.md)). These are the parts.

- **The setting.** `LEDGER_STORE` is `postgres` (the default) or
  `tigerbeetle`. The app records the chosen store in the database the
  first time it starts, and does not run if the setting later
  disagrees, so the store cannot change under a running app. This part is
  done.
- **`src/server/ledger`.** Two adapters behind the ledger port
  (`port.ts`), in `postgres` and `tigerbeetle`, chosen in `store.ts`. This
  part is done.
- **`src/domain/ledger`.** The codes of kinds, buckets and assets
  (`codes.ts`), and a journal as pairs (`pairs.ts`). This part is done.
- **The flows.** They are written once, for either store, and this part
  is done: each collects the journals of a commit point and posts them
  once, and a request posts its lock after all it writes for the record.
  With Postgres the journals still commit with the record, its state, and
  any audit row and outbox event, a fill included.
- **Operations.** The sweeper that compares the two, the differences on the
  ledger page of the console, and [the runbook](runbooks/tigerbeetle.md).
  This part is done.
- **Tests.** Both adapters run the contract
  (`test/contracts/ledger-store.ts`) and the random run against
  `createBook()`. TigerBeetle has no template databases to clone, so its
  tests share one container, and each test database has a namespace of its
  own in it. With `LEDGER_STORE=tigerbeetle` all the integration tests run
  on it, but for those of the demo, and with `E2E_LEDGER_STORE=tigerbeetle`
  the end-to-end tests do. More of them lose commits: after each chain of
  every flow (`walk.integration.test.ts`), at random
  (`crashes.integration.test.ts`), and by killing real processes
  (`killed-worker` and `killed-server`). This part is done.

## Sources

TigerBeetle, all read on 1 December 2026:

- [Home page](https://tigerbeetle.com) and [Start](https://docs.tigerbeetle.com/start/)
- [System architecture](https://docs.tigerbeetle.com/coding/system-architecture/)
- [Data modeling](https://docs.tigerbeetle.com/coding/data-modeling/)
- [Two-phase transfers](https://docs.tigerbeetle.com/coding/two-phase-transfers/)
- [Linked events](https://docs.tigerbeetle.com/coding/linked-events/), and
  how a chain answers in the
  [0.18.0 state machine](https://github.com/tigerbeetle/tigerbeetle/blob/0.18.0/src/state_machine.zig)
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
- [Release 0.17.4](https://github.com/tigerbeetle/tigerbeetle/releases/tag/0.17.4),
  [release 0.18.0](https://github.com/tigerbeetle/tigerbeetle/releases/tag/0.18.0)
  and the [changelog](https://github.com/tigerbeetle/tigerbeetle/blob/main/CHANGELOG.md)
- [TigerBeetle Cloud](https://tigerbeetle.com/cloud)
- [Jepsen's analysis of TigerBeetle 0.16.11](https://jepsen.io/analyses/tigerbeetle-0.16.11)
- [The write last, read first rule](https://tigerbeetle.com/blog/2025-11-06-the-write-last-read-first-rule/),
  a guest post on TigerBeetle's blog
