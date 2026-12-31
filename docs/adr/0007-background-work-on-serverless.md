# 0007: Background work without a worker process

Status: accepted

Date: 2026-11-29

## Context

Something has to call `drain` for the outbox
([ADR 0006](0006-postgres-outbox.md)), and something has to ask a provider
again about a transfer that is not final. The usual answer is a worker that
loops forever. The default deployment here is serverless, where code runs when
a request or a schedule invokes it and is frozen afterwards.

Schedules on a small plan are coarse as well. The hosting plan this starter
targets runs a cron job once a day at most, and even a tick every 15 minutes
is too slow for a customer watching a deposit.

## Decision

Background work is one function with a time budget, `runBackgroundWork`
(`src/server/work`). Several triggers call it, and none has to be reliable
alone.

A run looks first whether money has stopped moving, and alerts if so
([ADR 0022](0022-alerts-go-past-what-they-watch.md)). Then it drains the
outbox, which is work that follows from a change. Then it runs the sweepers,
one per flow, which pick up rows whose `next_attempt_at` is due: work that
follows from time passing, such as asking the bank again.

### The triggers

1. **After a write.** A route that appends an event calls
   `kickBackgroundWork()`: a run of 2.5 seconds, after the response is sent.
   Most work is done here, a moment after the customer has their answer.
2. **On a status poll,** while what the route returns is pending. A customer
   who waits keeps the queue moving.
3. **A scheduled tick.** `POST /api/cron/tick`, 20 seconds, asked for every 15
   minutes by `.github/workflows/tick.yml`. It catches retries whose wait has
   passed and work nobody is watching.
4. **The daily job.** The platform's cron calls `/api/cron/daily`, which
   purges expired rows and then does what the tick does.

### What makes this safe

- **Runs may overlap.** Drains and sweepers claim with `SKIP LOCKED`, and a
  lock per aggregate puts handlers in line. In one process only one kick runs
  at a time, or piled-up kicks would take the connections the requests need.
- **The budget is shared out.** The outbox gets at most 60 percent, and the
  sweepers split the rest evenly, so a busy outbox cannot starve the status
  polls. It is checked between units of work and never interrupts one: a
  sweeper that ignores its budget takes the time of those after it.
- **A sweeper leaves a record alone while one of its events is unfinished**
  (`noUnfinishedEvent`). Without that, one dead poll queued 192 more in eight
  days of hourly runs, and fifty such records made an unrelated drain forty
  times slower.
- **Deadlines live in the sweeper,** not only in a handler. No handler runs
  for a record whose events are held back. Such a record is left for on-call
  and counted as `stuck` in the run's result.
- **One switch stops it all.** `outbox_paused` stops the drain and the
  sweepers, within one unit of work. The alerts and the daily purge go on.
- **A killed function loses nothing.** The connection drops, the transaction
  rolls back, and the next drain takes the event back after two minutes. A
  function that is frozen instead keeps its transaction and its row lock until
  Postgres or the pooler closes the connection.
- **Nothing needs a session:** no `LISTEN`, and only transaction scoped locks.
  So all of it works behind a transaction pooler.

## Alternatives

A worker that runs for ever is not ruled out. On a platform with processes it
is a loop around `runBackgroundWork`, a few lines, next to the triggers above.

## Consequences

- No worker to deploy or keep alive, and no bill for one.
- Work that a request starts is handled at once. Work only a schedule can
  notice waits for the next tick, so retries come up to one tick late.
- **The tick does not keep its times.** On the public demo GitHub ran the
  workflow 54 times in 18 days, where about 1,700 were due, and it turns it
  off after 60 days without activity in the repository. A product needs a
  scheduler that keeps them
  ([which](../deploy.md#the-tick-has-to-keep-its-times)).
- Runs share the region and the limits of a request. A step that needs minutes
  belongs on a platform with a real worker. How much one run gets done is in
  [ADR 0006](0006-postgres-outbox.md#consequences).
- The daily route changes data on a GET, the method the platform's cron uses.
  `CRON_SECRET` is what keeps a crawler from running it, and without it the
  cron routes answer 503.
- A stuck flow needs someone to look:
  [the runbook](../runbooks/stuck-background-work.md).
