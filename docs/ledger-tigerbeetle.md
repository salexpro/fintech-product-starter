# The ledger in TigerBeetle

With `LEDGER_STORE=tigerbeetle` the balances are in
[TigerBeetle](https://tigerbeetle.com), which has the last word on whether money
moved. Postgres keeps everything else, and a register of the journals. The two
do not commit together.

Why it is built like this is in
[ADR 0021](adr/0021-a-register-next-to-tigerbeetle.md), and what to do when
something is wrong in [the runbook](runbooks/tigerbeetle.md). The code is in
`src/server/ledger/tigerbeetle`, and so are the test files named below.

## Whether to choose it

[ADR 0013](adr/0013-ledger-store.md) has the reasons on both sides. **Expect it
to be slower than Postgres alone,** except for the one case it is here for: many
posts at once on the same account. In Postgres every post on the bank's account
locks its row until the commit, and here there is no such queue. You also get
limits and history enforced by the engine, whoever asks, and replication made
for a ledger.

You do not get the speed TigerBeetle is known for. Each journal is still written
to Postgres, and each post waits for both databases, one after the other.

First try to split the busy account in Postgres
([ADR 0004](adr/0004-ledger-buckets.md)). The lines for spread out accounts in
[the benchmark](#the-tests-and-the-benchmark) show the most that can give,
without a second database. If few of your transfers meet on one account, or you
deploy to serverless functions, stay with Postgres.

## Before you start on it

Set `LEDGER_STORE=tigerbeetle`, `TIGERBEETLE_ADDRESSES` and
`TIGERBEETLE_CLUSTER_ID` on an empty database. The first start writes the choice
down for good, and nothing imports a ledger from Postgres. You need:

- **A cluster, or the managed service.** TigerBeetle recommends six replicas,
  each with its own machine and disk. One replica loses the ledger with its
  disk. Run the binary, on Linux 5.11 or newer. TigerBeetle advises against
  Docker, and the one in `docker-compose.yml` is for a laptop.
- **Files formatted without `--development`,** all with one cluster id that you
  chose. 0 is for tests.
- **Server 0.18.1 or newer.** The client cannot be newer than the server.
- **A private network.** TigerBeetle has no sign-in. Whoever reaches its port
  can move all the money.
- **Few processes that run for long.** Each one is a client, scripts too. A
  replica answers 32 at a time by default, and a cluster remembers 64.
- **Enough connections to Postgres.** A post holds one while it waits for
  TigerBeetle, so `DATABASE_POOL_MAX` (5) is the most posts a process makes at
  once. When TigerBeetle is silent, each is held for up to four seconds.
- **Background work every minute or so.** It gives back the money that a lost
  request locked.
- **Backups of both, and a plan for a restore.** TigerBeetle cannot go back in
  time together with Postgres
  ([the runbook](runbooks/tigerbeetle.md#postgres-was-restored-from-a-backup)).
  With synchronous replication a failover of Postgres loses nothing. Nothing
  here builds a lost TigerBeetle again from the register.
- **On-call.** Watch `/api/health`, which answers 503 with
  `"ledger":"unreachable"`, and the `stuck` count of each run of background
  work.

## Who holds what

|                         | TigerBeetle                              | Postgres                            |
| ----------------------- | ---------------------------------------- | ----------------------------------- |
| Balances and limits     | An account per bucket and asset          | None. A trigger refuses them        |
| Whether a journal is in | The last word                            | The register                        |
| A journal               | A linked chain of debit and credit pairs | `ledger_journals`, `ledger_entries` |
| Records, states, events | Nothing                                  | All of it                           |

**Ids are hashes of what they name:** the kind and the reference of the journal,
the leg's place in it and the attempt. So a run that starts over sends the same
ids, and nothing has to be stored. The amount is not in the hash, so the same
event with another amount is refused.

Every id also has the database's own namespace in it, so two databases can share
a cluster. A copy of a database is refused, because it would move the money of
the first.

## One money move, from the request to the commit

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

The money moves after the register is written and before the commit. So a lost
run can leave journals that only TigerBeetle has, and never the other way round.
The register takes a kind and reference once, so a second run of the same
request waits at 3.

## Where it can be cut off

| What happens                                        | What comes next                                                                                             | The test                |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ----------------------- |
| The run dies before 6                               | Postgres rolls back, and nothing moved                                                                      | `post`                  |
| 6 is refused for lack of funds                      | 409 `INSUFFICIENT_FUNDS`, and the same key may be sent again                                                | `post`                  |
| The answer to 6 is lost                             | The same chain is sent once more and found there                                                            | `post`                  |
| No answer in four seconds                           | It may still land. A request answers 503 and is sent again under its key. The outbox runs a step again      | `post`, `killed-server` |
| The run dies after 6, and is asked for again        | The next run finds the journals, writes the register and commits. Nothing moves twice                       | `walk`, `killed-worker` |
| The same, and the next run knows more               | It takes over what is there and posts the rest under the next turn                                          | `decisions`             |
| The same, and the next run decides something else   | It posts nothing. Background work ends the record as TigerBeetle has it. Staff get 409 `LEDGER_AHEAD`       | `decisions`, `ahead`    |
| A lost chain arrives after another decision         | Its turn is taken, so it is refused whole                                                                   | `decisions`             |
| The run dies after 6, and nobody asks again         | [Background work](#what-the-sweeper-does-and-what-it-never-does) gives the money back, and the key is spent | `sweeper`               |
| Postgres goes back in time, or a standby takes over | No lock is given back until someone says so                                                                 | `sweeper`               |

Giving back a withdrawal whose settlement was lost undoes the settlement too.
`LEDGER_AHEAD` names the decision to make again. `crashes` makes hundreds of
random decisions with six workers, half of them lost, late or sent twice, and
compares each balance with its records.

## Turns

Each journal happens once, and that is not enough. A customer has two
withdrawals of 400 dollars, and 800 locked for them:

1. The bank says the first payout went through. Run A posts the settlement,
   loses its transaction, and its chain is slow.
2. The event runs again. By now the bank says the payout failed, so run B gives
   the lock back.
3. The chain of run A arrives. It takes 400 dollars out of `locked`, and they
   are there: they are the lock of the second withdrawal.

The first withdrawal is paid out and given back. No balance is below zero, and
each journal happened once.

So the posts about a record are numbered (`turns.ts`). Postgres counts the ones
that committed (`ledger_turns`). A chain begins with a **guard**, a transfer of
nothing whose id is made of the record and the next number. TigerBeetle takes an
id once, and a chain whole or not at all.

Run A and run B both started from three committed posts, so both ask for turn 4.
Run B gets it, and the chain of run A is refused whole. Had run A's chain been
first, run B would find the settlement and undo it with the lock. If it lands
just after run B has looked, run B throws `LedgerAheadError` and the next run
goes on from what is there.

- **A decision that moves nothing takes a turn too.** Sending a parked payout
  again moves no money, and rules out that it failed.
- **So does a run that is about to ask a provider again.** The run before it may
  have been refused and have given the money back. If the provider now took what
  it had refused, the money would be out and back at once.
- **Callers hold the lock of the record and post every decision.** Of the posts
  in one transaction, at most one moves money.

**Attempts.** TigerBeetle remembers an id it refused for lack of funds and
answers `id_already_failed` from then on, also once the money is there. So the
attempt is part of the id, and the next number is tried only after the one
before it has answered that. After a hundred refusals the key counts as spent.

## What the sweeper does, and what it never does

`ledger.tigerbeetle` is part of each run of background work. It compares what
TigerBeetle wrote, once it is a minute old, with the register, and keeps what
differs in `ledger_differences`.

It puts one thing right: the lock of a request that was lost and never sent
again. It writes the lock into the register and takes its turn, so from then on
that request is answered 409 `IDEMPOTENCY_CONFLICT`. Then it undoes the lock. It
never

- **decides by age.** An open request has its row in the register, and the
  sweeper leaves it alone;
- **gives back a lock that something was decided about since,** or one of a
  customer Postgres does not know;
- **gives back any when there are more than five at once,** or when Postgres
  went back in time or a standby took over. The money may have left, and a
  person says when to go on;
- **repairs a journal** that differs or that only one side has. After ten
  minutes that counts as stuck, and `/ops/ledger` says what to do;
- **goes on with a TigerBeetle that lost data.** Each run first looks for the
  last transfer it saw.

## Balances and health

Balances are read from TigerBeetle alone. When it does not answer,
`GET /api/v1/balances` is 503, and so are the total and its chart. A balance can
be ahead of its record until the commit, or until a lost step ran again.

`health()` compares what went in and out of each account with the entries of the
register. It compares both totals and not only the balance, or two lost runs
that moved the same amount there and back would hide each other. On an account
that is always busy, later posts can still hide a missing journal.

Reconciliation with the bank and the journals in the console read the register.
What only TigerBeetle has is not in them.

## What a chart shows meanwhile

[The total](ledger.md#what-a-chart-is-read-from) is read from TigerBeetle and
its changes from the register, so it can be ahead of them by a post whose commit
is on its way or was lost. That part **counts as a change of now**: the line
still ends at the total, and the past stays where it was.

What the change was is a guess until its journal is in the register: shares mean
a trade, dollars that became as much ACUSD a conversion, and the rest is money
in or out. The cost of a share is left out until its fill is recorded.

## What the client does

- **It gives up.** TigerBeetle's own client waits for ever. Here it is closed
  after two seconds of silence, and each call is sent once more on a new one,
  which is safe because the ids are the same. After four seconds a read throws
  `LedgerUnreachableError` and a write `LedgerOutcomeUnknownError`: it may have
  happened.
- **It works around a crash in 0.18.1.** When the session of an idle client was
  ended, only the first call is answered. Those behind it hang, and the next one
  stops the Node process. So a call that finds the client idle goes alone.

## What TigerBeetle does that its documentation does not say

This code rests on these. The `server` test asks a real TigerBeetle for each, so
an upgrade that changes one fails there first.

- **The `linked` flag is saved and compared,** although the documentation says
  it is [not](https://docs.tigerbeetle.com/coding/linked-events/). The same leg
  at another place of a chain is not `exists`.
- **A chain that breaks spends one id,** that of the leg that broke it.
- **A chain stops at a first leg that exists,** whatever its other fields, and
  spends no id behind it. That is what makes a guard one.

Tried by hand only: a client over the limit of a replica gets no error and no
answer until another one leaves.

## What is not kept

- **The reason of a lost run.** TigerBeetle knows what became of the money and
  not why. A transfer ended this way can have the reason `ENDED_BY_LOST_RUN`.
- **A provider that changes its answer.** The first answer stands, and an audit
  row at `high` names the record. A broker that takes back a fill leaves an
  order nobody can finish in the app
  ([the runbook](runbooks/tigerbeetle.md#the-ledger-is-ahead-of-its-record)).
- **A market buy under its old key.** A run that starts over asks for a new
  price and needs another lock. Its key is spent, and the first lock is given
  back.
- **A post of any size.** One chain is one request: 8,189 transfers by default,
  the guard among them.
- **A restore that Postgres cannot tell.** The app notices a new timeline. A
  snapshot of the disk, or a dump put back into the same database, looks as if
  nothing had happened.
- **A proof on a cluster.** Every test here runs on one replica.

## The tests and the benchmark

`LEDGER_STORE=tigerbeetle pnpm test:integration` runs the integration tests of
the app on it, without those of the demo, and CI does so on each pull request
([the settings](../CONTRIBUTING.md#before-a-pull-request)).

`pnpm ledger:bench` posts the same journals to both stores, on one busy account
and spread out, with 1, 8 and 32 posts at a time, and then to TigerBeetle alone,
the most this design could reach. Run it on your own hardware: numbers from one
laptop with one replica would mislead, so there are none here.

## Versions and sources

Client and test server are 0.18.1, pinned. TigerBeetle is not at 1.0 and
promises no stable API yet ([upgrades](runbooks/tigerbeetle.md#upgrades)).

Read at that version on 23 December 2026:
[system architecture](https://docs.tigerbeetle.com/coding/system-architecture/),
[client sessions](https://docs.tigerbeetle.com/reference/sessions/),
[linked events](https://docs.tigerbeetle.com/coding/linked-events/),
[cluster](https://docs.tigerbeetle.com/operating/cluster/),
[deploying](https://docs.tigerbeetle.com/operating/deploying/) and
[Jepsen's analysis of 0.16.11](https://jepsen.io/analyses/tigerbeetle-0.16.11).
