# 0006: A transactional outbox in Postgres

Status: accepted

Date: 2026-11-29

## Context

Most money flows go on after the request that started them. A withdrawal is
requested, screened, sent to the bank and settled, and each step has to happen
once.

The classic bug is the dual write: save the transfer, then publish a message
to a queue. If the process dies between the two, the transfer exists and
nothing will ever move it. Publish first, and there can be a message about a
transfer that was never saved.

## Decision

Follow-up work is a row in `outbox_events`, written in the transaction of the
change it describes (`append(tx, event)`). `drain(db, options)` in
`src/server/outbox/drain.ts` then handles the events:

- **Any number of drains can run at once.** They claim batches with
  `FOR UPDATE SKIP LOCKED`.
- **One transaction per event.** The handler's writes and the event being
  marked `done` commit together, or both roll back.
- **One aggregate at a time, in order.** Only the first unfinished event of a
  transfer or an order can be claimed, and the handler holds an advisory lock
  on it. The lock is transaction scoped, so it works behind a pooler.
- **An attempt is counted before the handler runs,** in a commit of its own.
  An event that kills every worker that touches it still ends up dead.
- **33 attempts by default,** with a wait that doubles from a second to five
  minutes, half of it random. That is 62 minutes to just over two hours, so a
  provider that is down for an hour does not leave dead events behind.
- **A dead event blocks its aggregate.** The later steps wait until an
  operator fixes the cause and requeues it. A stuck transfer is visible and
  safe. One that skipped a step is neither.
- **A lost worker's claim is taken back after two minutes.** An event whose
  handler never started goes back with no attempt used. A handler that is
  still running holds a lock on its row, so nobody takes its event, however
  slow it is.
- **An emergency stop** (`outbox_paused`), and a switch per event type. Events
  pile up while one is on and are handled after.

### What "exactly once" means here

An event's **database** effects are applied once. A call to a provider cannot
be part of that transaction: a handler can call the bank, crash before the
commit and run again. So it passes an idempotency key made from the record and
the step, such as `payout:<transferId>` (`providerKey`), and never the event's
id. The same step can run under another event after a requeue, and must reach
the same payout.

A ledger in TigerBeetle is outside the transaction too
([ADR 0021](0021-a-register-next-to-tigerbeetle.md)).

## Alternatives

- **A message broker** (a queue service, Kafka, Redis streams). Better
  throughput and fan-out, and one more system to run and secure. Without an
  outbox in front of it, it brings the dual write back.
- **LISTEN and NOTIFY.** Fast, but it needs a session held open, which a
  transaction pooler and serverless do not give.
- **The next step inline in the request.** A slow provider then fails the
  customer's request, and a crash loses the step.

## Consequences

- No lost work and no orphan messages, with one system.
- **One drain is slow.** It handles events one by one and keeps the
  transaction open while the provider answers, so the provider's latency sets
  the ceiling. On a laptop, on 30 December 2026: with 4 ms to the database and
  the mocks, one scheduled run handled 116 events, about 20 withdrawals. With
  a provider that takes 300 ms it was 3 events a second, and five drains
  together did 13.

  A scheduled run lasts 20 seconds and gives the outbox 60 percent of them.
  5,000 payouts to a bank that takes two seconds would keep one drain busy for
  close to three hours.

- **What to change first: run several drains side by side.** Claims, order and
  locks already allow it. Each holds a database connection for as long as its
  provider call takes, so raise `DATABASE_POOL_MAX` (5) with their number.
  Then replace the schedule with a worker that loops, since between two runs
  nothing drains ([ADR 0007](0007-background-work-on-serverless.md)). The
  payouts of one customer stay one at a time either way
  ([why](../ledger.md#the-order-of-locks)). A broker comes after that, and not
  before the table itself is the limit.
- Done rows pile up. The job that prunes them is not written.
- Two transactions that append for one aggregate at the same moment must
  already serialize on its row. The money flows do.
