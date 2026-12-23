# 0006: A transactional outbox in Postgres

Status: accepted

## Context

Most money flows continue after the request that started them. A
withdrawal is requested, then screened, then sent to the bank, then
settled. Each later step is work that must happen, and happen once.

The classic bug is the dual write: save the transfer, then publish a
message to a queue. If the process dies between the two, the transfer
exists and nothing will ever move it. Publishing first has the opposite
failure: a message about a transfer that was never saved.

A message broker would also be one more system to run, secure and
monitor, for a starter whose first deployment is a single app and a
single database.

## Decision

Follow-up work is an **event row in Postgres**, written in the same
transaction as the change it describes. `append(tx, event)` inserts into
`outbox_events`. Either the change and its event both commit, or neither
does.

`drain(db, options)` then handles events:

- **Claiming.** A drain marks a batch `processing` with
  `FOR UPDATE SKIP LOCKED`, so any number of drains can run at once
  without waiting on each other or taking the same row.
- **One transaction per event.** The handler's writes and the event
  being marked `done` commit together. If the handler throws, both roll
  back.
- **A lock per aggregate.** The handler transaction takes
  `pg_advisory_xact_lock` on the aggregate (the transfer, the order). The
  lock is transaction scoped, so it works behind a connection pooler. The
  transaction locks the event's row before it waits for the aggregate,
  so a worker that is waiting still holds its event.
- **Order per aggregate.** Only the first unfinished event of an
  aggregate can be claimed. Events of different aggregates run in
  parallel.
- **Attempts.** `attempts` counts handler runs that started. A run is
  counted by a short statement that commits just before the handler's
  transaction opens. Being claimed is not an attempt. A handler that
  kills its worker rolls back only its own transaction, so its attempt
  stays counted, and an event that kills every worker that runs it
  still ends up dead.
- **Retries.** A failed attempt schedules the next one with a wait that
  doubles from one second up to a cap of five minutes, half of it
  random. The calculation is a pure function in
  `src/domain/outbox/backoff.ts`.
- **How long an event is retried.** 33 attempts by default
  (`DEFAULT_MAX_ATTEMPTS`). The waits between them add up to between
  62 minutes and just over two hours (`retryWindowMs`), so an outage of a
  provider that lasts an hour does not end in a dead event, with the
  money its flow set aside held until a person steps in. A handler that
  needs a shorter or a longer window registers with its own number:
  `register(type, handler, { maxAttempts })`.
- **Dead events.** After the last attempt the event is marked `dead` and
  an audit row is written. A dead event holds back the later events of
  its aggregate, so a flow never skips a step. An operator fixes the
  cause and calls `requeueDead`.
- **Stale claims.** A handler that is still running holds a row lock on
  its event, and the reclaim skips locked rows, so the event a slow
  worker is running is never taken from it. The other events of its
  batch wait unlocked. A claim that no handler holds is taken back once
  it is two minutes old, in one of two ways:
  - **Never started.** The event goes back to `pending` as it was. No
    attempt was used, so it is never marked dead for this. The two
    minutes count from the claim. This is what happens to the rest of a
    batch behind a slow or killed handler, and another drain then runs
    those events.
  - **Started, then left.** The run began and nothing holds the event
    any more: the worker stopped during it. The attempt counts, and the
    event is marked dead if it was the last one. The two minutes count
    from the start of the run, not from when the worker let go.
- **A handler that throws.** It runs in a savepoint. Its writes are
  undone, and the same transaction, still holding the event's row,
  records the error and the wait before the next attempt. So a run that
  took longer than two minutes and then failed is not mistaken for one
  whose worker stopped: no other drain can take the event in between.
- **Emergency stop.** `system_switches` has `outbox_paused`, which stops
  every drain before its next batch, and one switch per event type.
  Events keep being appended while a switch is on, and are handled when
  it is turned off.
- **Deterministic ids.** An event id is a UUIDv5 of the aggregate, the
  event type and a business key. Appending the same event twice stores
  it once.

Handlers are registered by event type in `src/server/outbox/handlers.ts`.
A drain only claims types it has a handler for.

## What "exactly once" means here

An event's **database effects** are applied exactly once: they commit in
the same transaction that marks the event done, and a second worker
holding the same event finds its claim gone.

A call to something **outside the database** cannot be part of that
transaction. A handler may call a provider, crash before it commits and
run again. Such a handler passes the provider an idempotency key made
from the record and the step, with `providerKey` (`payout:<transferId>`),
so the second call is recognized. Not the event id: a step can also run
under a fresh event, after a requeue or when a parked record resumes,
and it must reach the same outside record. Mock providers in this repo
behave the same way.

The ledger is outside too when it is in TigerBeetle. Its journals carry ids
made from the record and the step, so a second run finds them there. One
that decides something else than the run before it is refused
([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).

## Alternatives

- **A message broker** (a queue service, Kafka, Redis streams). Better
  throughput and fan-out. It brings back the dual write unless it is fed
  from an outbox anyway.
- **LISTEN and NOTIFY** to wake workers. Fast, but it needs a session
  held open, which a transaction pooler and serverless do not give.
  Drains here are started by the triggers in ADR 0007.
- **Running the next step inline in the request.** Simple, but a slow or
  failing provider then fails the customer's request, and a crash loses
  the step.

## Consequences

- No lost follow-up work and no orphan messages, with one system.
- The outbox table is a queue in a relational database. That is fine
  into the thousands of events per second and is the first thing to move
  when it is not.
- Done rows accumulate and need pruning by age. That job is not written
  yet.
- Order is per aggregate, by position in the outbox. Two transactions
  that append for the same aggregate at once must already serialize on
  that aggregate's row, which money flows do.
- A dead event blocks its aggregate until someone acts. That is a
  deliberate trade: a stuck transfer is visible and safe, and a transfer
  that skipped a step is neither.
