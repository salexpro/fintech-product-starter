# 0007: Background work without a worker process

Status: accepted

## Context

The outbox (ADR 0006) needs something to call `drain`. The usual answer
is a worker process that loops forever. The default deployment for this
starter is serverless, where there is no process that stays up: code
runs when a request or a schedule invokes it and is frozen afterwards.

Scheduled invocations on a free or small plan are also coarse. A tick
every 15 minutes is too slow for a customer watching a deposit.

## Decision

`drain` is a plain function with a time budget, and several triggers
call it. None of them is required to be reliable alone.

1. **Inline, after a write.** A route that appends an event schedules a
   drain to run after the response has been sent (`after()` in Next.js).
   The common case is handled within the same invocation, a moment
   after the customer gets their answer.
2. **On status polls.** While a transfer or order is pending, the
   interface polls its status. That endpoint runs a short drain when
   something is pending. A customer who is waiting keeps the queue
   moving.
3. **From a scheduled tick.** A scheduled job calls `/api/cron/tick`
   every few minutes, and a daily job does the same. This catches
   retries whose wait has passed and work that no one is watching.

Rules that make this safe:

- **Any number of drains may overlap.** Claims use `SKIP LOCKED`, and a
  lock per aggregate serializes handlers, so concurrent triggers cost a
  query or two and never apply an event twice.
- **Every drain has a budget.** `budgetMs` is set below the platform's
  function time limit. A drain that runs out gives back what it claimed
  without counting an attempt.
- **A killed invocation is expected.** If the platform stops a function
  mid-handler, the transaction rolls back and the claim goes stale. The
  next drain reclaims it after two minutes.
- **Nothing needs a session.** Locks are transaction scoped, and there
  is no `LISTEN`. The app works behind a transaction pooler, which
  serverless Postgres needs.

A long-running worker is optional. On a platform with processes, a loop
that calls `drain` with a sleep when the queue is empty is a few lines,
and it can run next to the triggers above without any change to them.

## Consequences

- No worker to deploy, scale or keep alive, and no extra bill for one.
- Latency depends on activity. Work started by a request is handled at
  once. Work that only a schedule will notice waits for the next tick.
  Retries are therefore late by up to one tick, which the backoff
  already tolerates.
- Drains run with the request's region and limits. Handlers must stay
  short: a handler that needs minutes belongs on a platform with a real
  worker.
- The triggers themselves arrive with the HTTP layer and the flows in
  later versions. This version provides `drain` and the tests that show
  overlapping drains are safe.
