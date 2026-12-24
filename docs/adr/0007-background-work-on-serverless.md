# 0007: Background work without a worker process

Status: accepted

## Context

The outbox (ADR 0006) needs something to call `drain`. So do the flows
that wait for a provider: a submitted transfer has to be asked about
again until it is final. The usual answer is a worker process that
loops forever. The default deployment for this starter is serverless,
where there is no process that stays up: code runs when a request or a
schedule invokes it and is frozen afterwards.

Scheduled invocations on a free or small plan are also coarse. The
hosting plan this starter targets runs a cron job once a day at most. A
tick every 15 minutes from elsewhere is still too slow for a customer
watching a deposit.

## Decision

Background work is one plain function with a time budget,
`runBackgroundWork` in `src/server/work`, and several triggers call it.
None of them is required to be reliable alone.

### What a run does

1. **It drains the outbox** with the handlers registered in
   `src/server/outbox/handlers.ts`. This is work that follows from a
   change: "this transfer was created, submit it".
2. **It runs each sweeper** registered in `src/server/work/sweepers.ts`.
   A sweeper picks up the rows of one flow whose `next_attempt_at` is
   due and moves each a step. This is work that follows from time
   passing: "this transfer was submitted a while ago, ask again". This
   phase polls providers for status, so every flow that waits for one
   has a sweeper. Inbound provider webhooks arrive in a later milestone.

It answers with counts: what the drain did, what each sweeper handled,
and how many sweepers failed.

### The triggers

1. **Inline, after a write.** A route that appends an event calls
   `kickBackgroundWork()`. It schedules a short run, two and a half
   seconds, for after the response has been sent (`after()` in Next.js).
   The response is sent after the route's transaction has committed, so
   the run sees the event. The common case is handled within the same
   invocation, a moment after the customer gets their answer.
2. **On status polls.** While a transfer or order is pending, the
   interface polls its status. That route calls `kickBackgroundWork()`
   too while the thing it returns is pending. A customer who is waiting
   keeps the queue moving. The balances route does the same while any
   money is pending or locked. It does not ask why, so it also kicks for
   a withdrawal that waits for a person, and that run finds nothing to do.
3. **From a scheduled tick.** `POST /api/cron/tick` runs once with a
   budget of 20 seconds. A workflow, `.github/workflows/tick.yml`, asks
   for one every 15 minutes. This catches retries whose wait has passed
   and work that no one is watching.
4. **From the daily job.** The platform's own cron calls
   `/api/cron/daily` once a day (`vercel.json`). It removes expired
   step-up grants, rate limit counters and idempotency records, and
   then does what the tick does. On a deployment where the workflow is
   not set up, this is the one run that is certain to happen.

A kick does nothing, and does not throw, outside a request or on a
deployment without a database. Tests, the seed and scripts call
services directly and never notice it.

### The cron routes

Both routes are built by `defineRoute` from contracts with
`auth: 'cron'` ([docs/api.md](../api.md)).

- The caller sends `CRON_SECRET` as a bearer token, and the route
  compares it in constant time. The platform's cron sends that header by
  itself when the variable is set on the project. The workflow reads the
  same value from a repository secret.
- Without `CRON_SECRET` the routes answer 503 and run nothing. Nothing
  is open by default.
- The platform's cron calls with GET, so the daily route answers GET as
  well as POST. The tick is POST only.
- Each has a rate limit, counted after the secret was checked.

### Rules that make this safe

- **Runs may overlap, and are safe when they do.** Outbox claims use
  `SKIP LOCKED`, and a lock per aggregate serializes handlers, so
  concurrent triggers cost a query or two and never apply an event
  twice. Sweepers claim their rows with `FOR UPDATE SKIP LOCKED` for the
  same reason. Each run has a worker id of its own. The tick, the daily
  job and the kicks of other instances all overlap freely.
- **One kick at a time in a process.** A run holds a connection of the
  instance's pool while a handler works. Kicks that piled up in one
  instance would take the connections its requests need. So a kick that
  arrives while another runs in the same process does not start a run
  of its own: the kicks that arrive meanwhile are folded into one more
  run after the current one, and any that arrive during that run are
  dropped. The tick, or the next kick, picks up what they were for. A
  kick's run that never ends is taken for dead once it is 30 seconds
  past its budget, so one stuck call cannot turn kicks off for the life
  of the process.
- **Every run has a budget.** `budgetMs` is set below the platform's
  function time limit. The budget is checked before each event and
  before each sweeper, not while a handler runs. A drain that runs out
  gives back the events it claimed but had not started, and no attempt
  is counted for them. A handler that runs on past the budget can
  outlast the two minutes of the reclaim. Another drain has then taken
  over the events that were waiting behind it. The slow drain counts
  them as lost, not released, and they still used no attempt for the
  wait.
- **The budget is shared out.** With sweepers registered, the outbox
  gets at most 60% of a run. The sweepers split what is left evenly:
  each gets the remaining time divided by the sweepers still to run. A
  busy outbox cannot keep the sweepers from running, and a slow first
  sweeper cannot starve the last.
- **The watch comes first, and on top.** Before anything else a run looks
  whether money has stopped moving, and tells somebody
  ([ADR 0022](0022-alerts-go-past-what-they-watch.md)). The time its
  messages take is not taken from the budget.
- **One stop for everything but the watch.** The `outbox_paused` switch
  stops the sweepers as well as the drain. It is read before every outbox batch
  and before every sweeper. Events keep being appended and rows stay
  due while it is on, and are handled when it is turned off. The daily
  clean-up still runs: removing expired rows moves no flow along.
- **A sweeper leaves a record alone while one of its events is
  unfinished.** The outbox holds the later events of a record behind
  one that is pending, retrying or dead. A sweeper that went on
  appending would queue another event on every run: a poll that went
  dead once queued 192 more in eight days of hourly runs, and fifty
  such records made an unrelated drain forty times slower. So every
  sweeper picks its rows with `noUnfinishedEvent(aggregateType,
idColumn)` from `src/server/work/unfinished.ts`, a `NOT EXISTS` on
  the index of unfinished events, and picks the record up again on the
  first run after its event is done.
- **A deadline lives in the sweeper.** An expiry or a give-up after
  some days that a flow promises is checked by the sweeper itself, not
  only in a handler, because no handler of that record runs while its
  events are held. A free record past its deadline is moved on in the
  sweeper's own transaction. One held back by an unfinished event is
  left for a person and counted as `stuck` in the run's result; it
  moves once the event is requeued and handled. Where the event itself
  ends the record, only a dead one counts.
- **A failure stays where it happened.** A sweeper that throws is
  logged with its name and counted in the result, and the others still
  run. One that goes on throwing is told to somebody
  ([alerts](../alerts.md)). A failed kick is logged and cannot fail the request, which has
  been answered by then.
- **A killed invocation is expected.** If the platform stops a function
  mid-handler, the connection drops and the transaction rolls back. The
  attempt was counted before the handler ran, so it stays counted. Two
  minutes after the run started, the next drain takes the event back,
  and marks it dead if that was its last attempt. The events the
  function had claimed but not started go back two minutes after the
  claim, with no attempt used. This relies on the connection closing
  when the function stops. A function that is frozen instead keeps its
  transaction open, and the row lock with it, until Postgres or the
  pooler closes the connection.
- **Nothing needs a session.** Locks are transaction scoped, and there
  is no `LISTEN`. The app works behind a transaction pooler, which
  serverless Postgres needs.

A long-running worker is optional. On a platform with processes, a loop
that calls `runBackgroundWork` with a sleep when there was nothing to do
is a few lines, and it can run next to the triggers above without any
change to them.

## Consequences

- No worker to deploy, scale or keep alive, and no extra bill for one.
- Latency depends on activity. Work started by a request is handled at
  once. Work that only a schedule will notice waits for the next tick.
  Retries are therefore late by up to one tick, which the backoff
  already tolerates. An event is retried 33 times by default, over an
  hour or two of waits (ADR 0006). On a deployment that only the tick
  wakes, each attempt waits for the next tick as well, so the window is
  longer, never shorter.
- The tick depends on a second system, and that one does not keep its
  times. The workflow asks for a run every 15 minutes. On the public demo
  it came 54 times in 18 days, where about 1,700 were due. It is also
  turned off in a repository with no activity for 60 days. A deployment
  then falls back to kicks and the daily run. A product needs a scheduler
  that keeps its times
  ([which](../deploy.md#the-tick-has-to-keep-its-times)).
- Runs share the request's region and limits. Handlers and sweepers
  must stay short: one that needs minutes belongs on a platform with a
  real worker.
- A sweeper is trusted with its budget. Nothing interrupts one that
  ignores it. It only takes the time of the ones after it.
- The daily route changes data on a GET, because that is the method the
  platform's cron uses. The secret is what keeps a crawler or a
  prefetch from running it.
- A stuck flow needs a person to look. See
  [the runbook](../runbooks/stuck-background-work.md).
