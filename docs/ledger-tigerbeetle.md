# The ledger in TigerBeetle

With `LEDGER_STORE=tigerbeetle` the balances are in
[TigerBeetle](https://tigerbeetle.com), and TigerBeetle has the last word
on whether money moved. Postgres keeps everything else, and a register of
the journals. The two do not commit together. This page says what can go
wrong between them, and what the code does about it.

[ADR 0013](adr/0013-ledger-store.md) says how to choose a store,
[ADR 0021](adr/0021-a-register-next-to-tigerbeetle.md) why this one is
built as it is, and [the runbook](runbooks/tigerbeetle.md) what to do when
something is wrong. Accounts, buckets and journals are the same in both
stores: [the ledger](ledger.md).

Files named without a folder are in `src/server/ledger/tigerbeetle`. A
test named `post` is `post.integration.test.ts` there.

## Whether to choose it

You get three things:

- **No queue for a busy account.** In Postgres every post on the bank's
  account locks its row until the commit, and the next one waits.
- **Limits and history in the engine.** A balance below zero is refused,
  and no transfer can be edited, whoever asks.
- **Replication made for this.** A cluster of replicas agrees on every
  request.

You do not get the speed TigerBeetle is known for. Each journal is still
written to Postgres, and each post waits for both databases, one after the
other. So expect it to be slower than Postgres alone, but for the one case
it is here for: many posts at once on the same account.
[The benchmark](#the-tests-and-the-benchmark) shows both on your machine.

First split the busy account in Postgres
([ADR 0004](adr/0004-ledger-buckets.md)). In the benchmark the lines for
spread out accounts show the most that this can give, and it needs no
second database.

You pay with a second database to run, background work that has to run,
and a person's time after each restore of Postgres. If few of your
transfers meet on one account, or if you deploy to serverless functions,
stay with Postgres.

## Before you start on it

Set `LEDGER_STORE=tigerbeetle`, `TIGERBEETLE_ADDRESSES` and
`TIGERBEETLE_CLUSTER_ID`, on an empty database. The first start writes the
choice down (`ledger_store`), and it is for good: the app refuses another
setting later, and nothing imports a ledger from Postgres
([`choice.ts`](../src/server/ledger/choice.ts)). You also need:

- **A cluster, or the managed service.** TigerBeetle recommends six
  replicas, each with a machine and a disk of its own. One replica alone
  loses the ledger with its disk. Run the binary, on Linux 5.11 or newer.
  TigerBeetle advises against Docker, and the one in `docker-compose.yml`
  is for a laptop.
- **Files formatted without `--development`,** all with one cluster id
  that you chose. 0 is for tests.
- **Version 0.18.1 of the server, or newer.** The client cannot be newer
  than the server.
- **A private network.** TigerBeetle has no sign-in. Whoever reaches its
  port can move all the money.
- **Few processes that run for long.** Each process of the app is a
  client, and so is each script. By default a replica answers 32 of them
  at a time, and a cluster remembers 64.
- **Enough connections to Postgres.** A post holds one while it waits for
  TigerBeetle, so `DATABASE_POOL_MAX`, 5 by default, is the most posts a
  process makes at once. When TigerBeetle is silent they are held for up to
  four seconds a call, and the rest of the app waits for them too.
- **The schedule for background work,** every minute or so. It gives back
  the money that a lost request locked.
- **Backups of both, and a plan for a restore.** TigerBeetle cannot go
  back in time together with Postgres
  ([the runbook](runbooks/tigerbeetle.md#postgres-was-restored-from-a-backup)).
  With synchronous replication a failover of Postgres loses nothing. Nothing
  here builds a lost TigerBeetle again from the register.
- **Somebody who is told.** Watch `/api/health`, which answers 503 with
  `"ledger":"unreachable"`, and the `stuck` of each run of background work.

## Who holds what

|                         | TigerBeetle                              | Postgres                            |
| ----------------------- | ---------------------------------------- | ----------------------------------- |
| Balances and limits     | An account per bucket and asset          | None. A trigger refuses them        |
| Whether a journal is in | The last word                            | The register                        |
| A journal               | A linked chain of debit and credit pairs | `ledger_journals`, `ledger_entries` |
| Kind and reference      | `code` and `user_data_128`               | `kind` and `reference`              |
| Records, states, events | Nothing                                  | All of it                           |

The numbers for kinds, assets and buckets are in
[`codes.ts`](../src/domain/ledger/codes.ts), and
[`pairs.ts`](../src/domain/ledger/pairs.ts) turns a journal into pairs.

**Ids are hashes of what they name** (`ids.ts`), so a run that starts over
sends the same ones and nothing has to be stored. A transfer is named by
the kind and the reference of its journal, its place in it and the
attempt. The amount is not in the name, so the same event with another
amount is refused. A reversal is named by the journal it undoes, so a
journal is undone once, whatever the reversal is called (`post`: "undoes a
journal once").

Every id has the **namespace** of its database in it, a random UUID in
`ledger_store`. So two databases can share a cluster. A copy of a database
is refused, because it would move the money of the first (`post`: "a copy
of the database on the same cluster stays apart").

## One money move, from the request to the commit

A withdrawal, up to the answer the customer gets:

```mermaid
sequenceDiagram
    participant C as Client
    participant A as Route
    participant P as Postgres
    participant T as TigerBeetle

    C->>A: POST withdrawals, key K
    A->>P: 1. Begin, claim key K
    A->>P: 2. Transfer, state, audit row, event
    A->>P: 3. Journal in the register
    A->>T: 4. Create the accounts it names
    A->>P: 5. Count the next turn of the transfer
    A->>T: 6. One chain, the guard of the turn and the legs
    T-->>A: Created, all or none
    A->>P: 7. Store the answer, commit
    A-->>C: 201, processing
```

1. The route opens a transaction and claims the key.
2. It writes the transfer, its first state, the audit row and the event.
   The id is made from the customer and the key
   ([`record-id.ts`](../src/server/db/record-id.ts)), so a request that
   comes again is about the same transfer.
3. `post` writes the journal to the register. A kind and reference can be
   there once, so a second run of the same request waits here.
4. It creates the accounts the journal names. If they exist, that is as
   good.
5. It counts the next [turn](#turns) of the transfer.
6. It sends one chain. TigerBeetle writes the whole of it or nothing.
7. The route stores its answer and commits. Background work takes the
   event from there, and each of its steps posts in the same way.

The money moves after the register is written and before the commit. So a
lost run can leave journals that only TigerBeetle has, and never the other
way round.

## Where it can be cut off

| What happens                                        | What comes next                                                                                                                                                                                                                                             | The test                                                                                       |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| The run dies before 6                               | Postgres rolls back, and nothing moved. A run that lost its transaction fails at 5 and sends nothing                                                                                                                                                        | `post`: "sends nothing for a run whose transaction has ended meanwhile"                        |
| 6 is refused for lack of funds                      | Nothing moved. 409 `INSUFFICIENT_FUNDS`, and the same key may be sent again                                                                                                                                                                                 | `post`: "a refused event can succeed later, once"                                              |
| The answer to 6 is lost                             | The same chain is sent once more, is found there, and the run goes on                                                                                                                                                                                       | `post`: "a lost answer, then the same call"                                                    |
| No answer in four seconds                           | Nobody knows, and it may still land. A request answers 503 and is sent again under its key. The outbox runs a step again                                                                                                                                    | `post`: "says that it does not know". `killed-server`                                          |
| The run dies after 6, and is asked for again        | The next run finds the journals, writes them to the register and commits. Nothing moves twice                                                                                                                                                               | `walk`: every flow, lost after each of its chains. `killed-worker`: a real process and SIGKILL |
| The same, and the next run knows more               | It takes over what is there, and posts the rest, such as a second fill, under the next turn                                                                                                                                                                 | `decisions`: "takes over what several lost runs left"                                          |
| The same, and the next run decides something else   | It posts nothing. Background work ends a transfer or a conversion as TigerBeetle has it. Staff get 409 `LEDGER_AHEAD`, which names the decision to make again. One exception: to give back a withdrawal whose settlement was lost undoes the settlement too | `decisions`: "does not let the second land once the first is in". `ahead`                      |
| A lost chain arrives after another decision         | Its turn is taken, so it is refused whole                                                                                                                                                                                                                   | `decisions`: "does not let the first, which is lost, land after the second"                    |
| The run dies after 6, and nobody asks again         | [Background work](#what-the-sweeper-does-and-what-it-never-does) gives the money back, and the key is spent                                                                                                                                                 | `sweeper`: "the lock of a lost request"                                                        |
| Postgres goes back in time, or a standby takes over | No lock is given back, and a person looks                                                                                                                                                                                                                   | `sweeper`: "a Postgres that went back to a backup", "a standby that took over"                 |

`crashes` does the others at random, but for the last row and a TigerBeetle
that is silent. It makes hundreds of decisions
about random records, one at a time and with six workers, and half of them
are lost, late or sent twice. In the end each balance has to be what the
records come to.

## Turns

Each journal has one id, so each happens once. That is not enough. Take a
customer with two withdrawals of 400 dollars, and 800 locked for them:

1. The bank says that the first payout went through. Run A posts the
   settlement. It loses its transaction, and its chain is slow.
2. The event runs again. By now the bank says that the payout failed, so
   run B gives the lock back.
3. The chain of run A arrives. It takes 400 dollars out of `locked`, and
   they are there: they are the lock of the second withdrawal.

The first withdrawal is paid out and given back. No balance is below zero,
and each journal happened once.

So the posts about a transfer, an order or a conversion are numbered
(`turns.ts`). Postgres counts the ones that committed (`ledger_turns`). A
chain begins with a **guard**: a transfer of nothing, between two accounts
that hold nothing, whose id is made of the record and the next number.
TigerBeetle takes an id once, and a chain whole or not at all.

```mermaid
sequenceDiagram
    participant A as Run A, settle
    participant T as TigerBeetle
    participant B as Run B, give back

    A-)T: Turn 4, settled. The chain is slow
    Note over A: Its transaction is lost
    Note over B: Postgres has counted 3
    B->>T: Turn 4, lock reverted
    T-->>B: Created
    Note over T: The chain of run A arrives
    T--)A: Turn 4 exists, nothing written
```

Both runs started from the same committed state, so both ask for turn 4.
Had the chain of run A been there first, run B would find the settlement,
take it over, and undo it together with the lock. Only if that chain lands
after run B has looked does run B find turn 4 taken by something it does
not know. Then it throws `LedgerAheadError`, and the run after it goes on
from what is there.

- **A decision that moves nothing takes a turn too.** To send a parked
  payout again moves no money, and rules out that it failed. `decisions`
  has fifteen pairs of decisions, and lets either one arrive first.
- **So does a run that is about to ask a provider again.** The run before
  it may have been refused, and have given the money back. If the provider
  now took what it had refused, the money would be out and back at once.
  With the turn taken, what has not landed by then never will
  (`leftByLostRun` in [`post.ts`](../src/server/ledger/post.ts)).
- **The callers keep two rules.** They hold the lock of the record, and
  they post every decision. [`port.ts`](../src/server/ledger/port.ts) says
  so. A transaction may post more than once, such as to settle and to park,
  and each post takes a turn. At most one of them moves money.

## Attempts after a refusal

TigerBeetle remembers an id that it refused for lack of funds. The same
transfer is answered `id_already_failed` from then on, also once the money
is there. But a customer may send the same form again under the same key.

So the attempt is part of the id. The next number is tried only after the
one before it has answered `id_already_failed`, and so two attempts at one
journal can never both exist (`post`: "two attempts never both exist").
Only the journal that was short spends one. After a hundred refusals the
key counts as spent.

## What the sweeper does, and what it never does

`ledger.tigerbeetle` (`sweeper.ts`) is part of each run of background work.
It takes what TigerBeetle wrote since its last run, once it is a minute old,
and every record that took a turn, and compares their journals with the
register. What differs goes to `ledger_differences`, and is closed once it
is over.

It puts one thing right: the lock of a request that was lost and never
sent again (`release.ts`). First it writes the lock in the register and
takes its turn, as the request would have, and commits. From then on that
request is answered 409 `IDEMPOTENCY_CONFLICT`, and the client takes a new
key. Then it posts the journal that undoes the lock. If it dies in between,
the next run goes on.

It never

- **decides by age.** A request that is still open has its row in the
  register. The sweeper waits a second for it, and then leaves the lock to
  the next run (`sweeper`: "an open request is never robbed");
- **gives back a lock that something was decided about since,** or one of
  a customer Postgres does not know (`sweeper`: "gives back only what
  nothing was decided about since");
- **gives back any when there are more than five at once,** or when
  Postgres went back in time or a standby took over. The money may have
  left. A person says when to go on (`sweeper`: "six orphans release none");
- **repairs a journal** that only one side has, or that is not the same in
  both. After ten minutes such a difference counts as stuck, and
  `/ops/ledger` says what to do;
- **goes on with a TigerBeetle that lost data.** Each run begins with the
  last transfer it saw, and stops if that one is gone (`sweeper`: "has to
  be there still").

## Balances and health

**Balances** are read from TigerBeetle alone. When it does not answer,
`GET /api/v1/balances` is 503, and so are the total of a customer and its
chart. A balance can be ahead of its record, until the commit or until a lost
step ran again.

**`health()`** compares what went in and out of each account in TigerBeetle
with the entries of the register. Posts go on meanwhile, so it reads the
register, then TigerBeetle, and then gives the register two seconds to
catch up. It compares both totals and not only the balance, or two lost
runs that moved the same amount there and back would hide each other
(`decisions`: "says so when two lost runs"). On an account that is always
busy, later posts can still hide a missing journal. The other accounts of
that journal show it, unless they are as busy.

**The reconciliation with the bank,** and the journals in the ops console,
read the register. What only TigerBeetle has is not in them.

## What a chart shows meanwhile

[The total of a customer](ledger.md#what-a-chart-is-read-from) is read from
TigerBeetle, and what changed it from the register. Postgres is read first.
So the balance is never behind the entries, and it can be ahead of them: by a
post whose commit is on its way, or by a step whose commit was lost.

What it is ahead of them **counts as a change of now**. The line still ends
at the total, and the past stays where it was. Worked out backwards from the
balance alone, every point of the past would have money that only just came
in.

What the change was is not known before its journal is in the register. With
shares in it, it is taken for a trade. Dollars that turned into as much ACUSD
are a conversion. The rest is money that came in or left. If two lost steps
of one customer are mixed, money in, money out and what the prices did can be
wrong between themselves, and the line and the total are not. Once the step
has run again, the change is at the date of its record. What a share has cost,
and the gain on it, are left out until its fill is recorded here.

`src/server/portfolio/ahead.integration.test.ts` loses the commit of a
deposit, a withdrawal, a mint and a fill, and reads the chart before a commit
and after it.

## What the client does

`client.ts` keeps one client for the process.

- **It batches.** TigerBeetle's client has one request on its way at a
  time. Calls made meanwhile go together in the next: 200 at once take
  five requests at most (`client`: "puts many small calls made at once
  into a few requests"). A drain of the outbox runs one event at a time,
  so what fills a request is people and runs at the same moment.
- **It gives up.** TigerBeetle's client waits for an answer for ever. Here
  it is closed once it has heard nothing for two seconds, and each call on
  it is sent once more, on a new one. That is safe, because the ids are
  the same. After four seconds at most a read throws
  `LedgerUnreachableError`, and a write `LedgerOutcomeUnknownError`: it may
  have happened (`client.test.ts`).
- **It survives the end of its session.** A cluster keeps 64, and one more
  client ends the one that was quiet longest. The call goes to a new
  client.
- **It works around a crash.** When the session of an idle client was
  ended, version 0.18.1 answers only the call it had sent. Those queued
  behind it hang, and the next one stops the whole Node process. So a call
  that finds the client idle goes alone, and the others wait in our own
  code (`client`: "answers every call that finds its session ended").
- **It is loaded with the first call.** An app on Postgres never loads it
  (`loading.test.ts`).

## What TigerBeetle does that its documentation does not say

This code rests on these. `server` asks a real TigerBeetle for each, so an
upgrade that changes one fails there first.

- **It saves that transfers were linked.** The documentation says that it
  does [not](https://docs.tigerbeetle.com/coding/linked-events/). But the
  `linked` flag is kept and compared, so the same leg at another place of a
  chain is not `exists`. A run that knows more than the lost one cannot
  just send all its legs again: it reads what is behind the guard. "Compares
  `linked` too".
- **A chain that breaks spends one id,** that of the leg that broke it. So
  attempts are counted for each journal, and a refusal never spends a
  guard. "Spends only the id that broke a chain", "does not spend the id
  of a guard".
- **A chain stops at a first leg that exists,** whatever its other fields,
  and spends no id behind it. That is what makes a guard one. "Stops a
  chain at a guard it holds".
- **The client of an ended session leaves calls hanging,** as above. "Ends
  the session that was quiet longest".

One more has no test, and was tried by hand with 0.18.1. A client over the
limit of a replica gets no error and no answer until another one leaves.
The limits, 32 and with `--development` 8, are in the source of
[the command line](https://github.com/tigerbeetle/tigerbeetle/blob/0.18.1/src/tigerbeetle/cli.zig).

## What is not kept

- **One commit.** For a moment, or until a lost step runs again,
  TigerBeetle has moved money that no record explains (`post`: "the commit
  is lost after TigerBeetle took it").
- **The reason of a lost run.** TigerBeetle knows what became of the money
  and not why. A transfer that background work ends in this way can have the
  reason `ENDED_BY_LOST_RUN` (`decisions`: "background work ends it as
  TigerBeetle has it").
- **A provider that changes its answer.** Turns decide what lands in the
  ledger, and not what a bank does. When a bank or an issuer said one thing
  in a run that was lost and says another in the next, the first answer
  stands, and a row of high severity in the audit log names the record. When
  a broker takes back a fill or an end, which its
  [port](../src/server/providers/broker/port.ts) does not allow, the event
  of the order dies, and nobody can finish the order in the app
  ([the runbook](runbooks/tigerbeetle.md#the-ledger-is-ahead-of-its-record)).
- **A market buy under its old key.** A run that starts over asks for a new
  price and needs another lock. It is told that its key is spent, and the
  first lock is given back (`sweeper`: "is given back when a buy came again
  at another price").
- **A post of any size.** One chain is one request: 8,189 transfers by
  default, the guard among them. A larger one is refused whole (`post`:
  "refuses more legs than one request takes").
- **A restore that Postgres cannot tell.** It begins a new timeline when it
  is recovered from its log or a standby takes over, and the app sees that
  (`thisPostgres` in [`choice.ts`](../src/server/ledger/choice.ts)). A
  snapshot of the disk, or a dump put back into the same database, looks as
  if nothing had happened.
- **A proof on a cluster.** Every test here runs on one replica.

## The tests and the benchmark

```bash
LEDGER_STORE=tigerbeetle pnpm test:integration
```

runs the integration tests of the whole app with the ledger in TigerBeetle,
but for those of the demo, which refuses it. CI does that on each pull
request, and runs the end-to-end tests on it as well.
[CONTRIBUTING.md](../CONTRIBUTING.md#before-a-pull-request) has the
settings.

```bash
pnpm ledger:bench
```

posts the same journals to both stores, through the same `post()`: all on
the platform's bank account, and spread out, with 1, 8 and 32 posts at a
time. Then it sends the same transfers to TigerBeetle alone, with no
Postgres, no guard and no request for the accounts. That is the most this
design could reach, and what it gives up. It starts both servers itself, in Docker, or
uses those you name ([`bench.ts`](../scripts/ledger/bench.ts)). This page
has no numbers from it: they would be those of one laptop with one replica.

## Versions and sources

The client is `tigerbeetle-node` 0.18.1, pinned in `package.json`. The
server of the tests has the same version, pinned by digest in
`docker-compose.yml`. TigerBeetle is not at 1.0, and promises no stable API
yet. [The runbook](runbooks/tigerbeetle.md#upgrades) has the upgrade.

TigerBeetle's documentation at that version, read on 23 December 2026:

- [System architecture](https://docs.tigerbeetle.com/coding/system-architecture/),
  [data modeling](https://docs.tigerbeetle.com/coding/data-modeling/),
  [requests](https://docs.tigerbeetle.com/coding/requests/) and
  [client sessions](https://docs.tigerbeetle.com/reference/sessions/)
- [Linked events](https://docs.tigerbeetle.com/coding/linked-events/) and
  [the answers to a transfer](https://docs.tigerbeetle.com/reference/requests/create_transfers/),
  with the
  [state machine](https://github.com/tigerbeetle/tigerbeetle/blob/0.18.1/src/state_machine.zig)
- [Cluster](https://docs.tigerbeetle.com/operating/cluster/),
  [deploying](https://docs.tigerbeetle.com/operating/deploying/),
  [Docker](https://docs.tigerbeetle.com/operating/deploying/docker/) and
  [upgrading](https://docs.tigerbeetle.com/operating/upgrading/)
- [The changelog](https://github.com/tigerbeetle/tigerbeetle/blob/main/CHANGELOG.md),
  which has the oldest kernel under 0.17.4
- [Jepsen's analysis of 0.16.11](https://jepsen.io/analyses/tigerbeetle-0.16.11)
