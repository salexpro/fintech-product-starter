# Runbook: background work is stuck

Use this when something that should have moved on has not: a transfer
that stays pending, an order that never fills, a queue that grows.

Background work is the outbox and the sweepers. How it is triggered and
why is in [ADR 0007](../adr/0007-background-work-on-serverless.md). The
outbox itself is in [ADR 0006](../adr/0006-postgres-outbox.md).

## 1. Look before you touch

### Open the outbox screen

Start on `/ops/outbox` in the ops console. Every member of staff can
read it. It has what the queries below find, without a database
session:

- **How it stands:** events by status and by type, and how long the
  oldest pending event has waited. A dead count above zero is where to
  look first: each dead event holds back its record.
- **Switches:** whether the emergency stop is on, and which types are
  paused, who changed each and when. While the stop is on, every page
  of the console says so at the top.
- **Events:** dead first, then the oldest first, with filters for
  status, type and record. Paste a record's id into the field to see
  every unfinished event of it.
- **An event's page:** its record, with a link to the record's page,
  its attempts, its last error in the same words as the log line, the
  ids of its payload, and who requeued it before.

The record's story is in the audit log screen, `/ops/audit`, for the
roles that read it: open a row and follow "Everything about this
record". The ledger screen, `/ops/ledger`, says whether the ledger
still balances.

Use the tick route and the queries below when the console is not
there, or to see what one run did.

### Ask a run what it did

The tick route runs background work once and answers with counts:

```bash
curl --request POST \
  --header "Authorization: Bearer $CRON_SECRET" \
  https://app.example.org/api/cron/tick
```

```json
{
  "stopped": false,
  "outOfTime": false,
  "outbox": { "claimed": 3, "done": 2, "retried": 1, "dead": 0, "...": 0 },
  "sweepers": [{ "name": "transfers.settle", "handled": 5, "status": "done" }],
  "handled": 5,
  "failed": 0
}
```

| You see                            | It means                                                                                 |
| ---------------------------------- | ---------------------------------------------------------------------------------------- |
| `503 CRON_NOT_CONFIGURED`          | The deployment has no `CRON_SECRET`. Nothing scheduled can run                           |
| `401`                              | The secret you sent is not the deployment's                                              |
| `stopped: true`                    | The emergency stop is on. See step 2                                                     |
| `outOfTime: true`, again and again | There is more work than a run can do. Call the tick a few more times                     |
| `retried` above zero               | A handler failed and will be tried again. See "Read the failures"                        |
| `dead` above zero                  | An event used its last attempt. See step 3                                               |
| A sweeper with `status: failed`    | It threw. Search the log for `work.sweeper.failed` and its name                          |
| `stuck` above zero                 | A record needs a person: past its deadline, or parked. See step 3                        |
| All zeros, and the thing is stuck  | Look for a dead event of the record: `outbox.dead` counts only the run's own. See step 3 |

### Read the queue

An event that died in an earlier run is not in the `dead` count of a
later one. The run's `stuck` counts the transfers and conversions
behind it, but an order left `created` behind a dead `order.created`
event is not counted anywhere. To list every dead event, whatever run
it died in:

```sql
SELECT event_id, type, aggregate_type, aggregate_id, attempts, last_error
  FROM outbox_events
 WHERE status = 'dead'
 ORDER BY id;
```

```sql
-- How much is waiting, and in what state
SELECT status, count(*), min(next_attempt_at) AS next_due
  FROM outbox_events
 GROUP BY status;

-- What is failing, and why
SELECT event_id, type, aggregate_type, aggregate_id, attempts,
       next_attempt_at, last_error
  FROM outbox_events
 WHERE status IN ('pending', 'dead') AND attempts > 0
 ORDER BY id;

-- Every event of one record, in order
SELECT id, type, status, attempts, last_error, created_at, processed_at
  FROM outbox_events
 WHERE aggregate_type = 'transfer' AND aggregate_id = '<id>'
 ORDER BY id;
```

A `dead` event holds back the later events of its record, on purpose: a
flow never skips a step. So one dead event explains every event behind
it that is still `pending`.

### Read the failures

`last_error` holds the last failure of an event, and the log has a line
for every failed attempt, with the event `outbox.handler.failed`:

```json
{
  "event": "outbox.handler.failed",
  "eventId": "6f1c...",
  "type": "transfer.created",
  "aggregateType": "transfer",
  "aggregateId": "...",
  "workerId": "tick:...",
  "attempt": 3,
  "maxAttempts": 33,
  "outcome": "retry",
  "retryInMs": 38000,
  "error": "error: division by zero [22012]; via Error: Failed query: select ..."
}
```

- `outcome` is `retry` when it runs again after `retryInMs`, `dead`
  when that was the last attempt, and `lost` when another run had
  taken the event over by the time this one failed.
- The error reads the same in both places. The cause comes first, with
  its code in brackets when there is one, from Postgres (`22012`) or
  from Node (`ECONNREFUSED` for a database it could not reach), then what it
  came through. A failed query shows a short form of its statement and
  never its parameters, since those can hold anything a flow stored.
  So the values of the row a query was writing are not there: find
  them from the record the event is about.
- Search the log by `eventId` to see every attempt of one event, or by
  `type` to see whether one handler fails for everyone.

### Read the record's story

The transitions log has every move a record made, oldest first, and the
audit log has a row for every event that died:

```sql
SELECT from_state, to_state, reason, actor_type, created_at
  FROM state_transitions
 WHERE aggregate_type = 'transfer' AND aggregate_id = '<id>'
 ORDER BY id;

SELECT at, entity_id, after
  FROM audit_log
 WHERE action = 'outbox.event.dead'
 ORDER BY id DESC
 LIMIT 20;
```

## 2. The emergency stop

`outbox_paused` is a row in `system_switches`. While it is on:

- No outbox event is handled and no sweeper runs, on any instance. A
  run that is under way stops before its next batch or its next
  sweeper. A handler that has started is finished.
- Nothing is lost. Events are still appended and rows stay due. They
  are handled, in order, once the switch is off.
- Customers can still sign in, read and submit. What they submit waits.
- The daily clean-up still runs. It moves no flow along.

The daily clean-up removes expired step-up grants, rate limit counters
and idempotency records. The idempotency records go in batches of a
thousand. The grants and the counters each go in one `DELETE` with no
limit, as they did before background work existed. That is fine while
the job runs every day. After a long gap, with many rows to remove,
those two statements can take a while and hold their locks for that
long: run the daily job at a quiet time, or delete in batches by hand
first.

Turn it on when handlers are doing harm and you need them to stop now:
a provider is answering nonsense, a release posts wrong journals. Turn
it off when the cause is fixed.

### From the console

An ops admin turns it on and off on `/ops/outbox`, under Switches:

1. Press **Turn on the emergency stop**. The confirm says what stops.
2. Choose why from the list, confirm, and type your authenticator code
   (`ops:outbox:switch`, good for ten minutes).
3. The screen says it is on, and a banner shows at the top of every
   console page until someone turns it off. The change and its reason
   are in the audit log at high severity (`system.switch.changed`).

To stop one kind of event and leave the rest running, press **Pause**
on the row of its type, in the card below it. Its events wait in
order, and so do the later events of the same record.

If someone changed the switch while you were looking, the screen loads
it again and says so. Look, then decide again.

### Without the console

Change it through `setSwitch`, never with an `UPDATE`. The function
writes the switch and an audit row at high severity together, so there
is a record of who stopped the system and when. Run a short script:

```ts
// stop.ts, next to the other scripts. Not committed.
import './load-env'

import { OUTBOX_PAUSED_SWITCH } from '~domain/outbox/events'
import { closeDb, getDb } from '~server/db/client'
import { setSwitch } from '~server/system/switches'

async function main() {
  try {
    await setSwitch(getDb(), {
      key: OUTBOX_PAUSED_SWITCH,
      value: true, // false to turn it off again
      actor: { type: 'operator', id: '<your user id>' },
      note: 'HANDLERS_DOING_HARM', // from OUTBOX_SWITCH_NOTES
    })
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
```

```bash
pnpm exec tsx --conditions=react-server scripts/stop.ts
```

```sql
SELECT key, value, version, updated_by, updated_at FROM system_switches;
```

The switch `outbox_handler_paused:<event type>` stops one kind of event
the same way.

## 3. A dead event

An event is marked `dead` after its last attempt: 33 by default, which
is between about one and two hours of retries (ADR 0006), or the number
its handler was registered with. It will not run again on its own.

1. **Find out why.** Open the event from the Events list on
   `/ops/outbox`, dead ones first. Its page has the last error in the
   words of the log (see "Read the failures"), and the log has a line
   for every attempt.
2. **Fix the cause.** A bug needs a release. A provider outage needs to
   be over. Requeueing without a fix uses up another hour or two of
   attempts and ends in the same place. The event's page says so next
   to the button.
3. **Requeue it.** An ops admin presses **Requeue** on the event's
   page, chooses what was fixed and types their authenticator code
   (`ops:outbox:requeue`). The event goes back with a fresh set of
   attempts, the events waiting behind it on the same record are freed,
   and the audit log has a row at high severity with who and why
   (`outbox.event.requeued`). If a drain or someone else's requeue
   moved the event while you were looking, the screen loads it again
   and says so, and the page counts its requeues. An event whose type
   has no handler in the running version cannot be requeued: no drain
   would ever take it. Release the handler first.
4. **Run it.** A requeue from the console starts background work at
   once. Reload the event: it should be done within a moment. If it is
   pending again with one attempt more, the cause is not fixed.

Without the console, `requeueDead` does the same from a script:

```ts
// requeue.ts, next to the other scripts. Not committed.
import './load-env'

import { closeDb, getDb } from '~server/db/client'
import { requeueDead } from '~server/outbox/requeue'

async function main() {
  try {
    const requeued = await requeueDead(getDb(), {
      eventId: '<event_id of the dead event>',
      actor: { type: 'operator', id: '<your user id>' },
      note: 'FIX_RELEASED', // from OUTBOX_REQUEUE_NOTES
    })
    console.log(requeued ? 'Requeued.' : 'That event is not dead.')
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
```

```bash
pnpm exec tsx --conditions=react-server scripts/requeue.ts
```

Then call the tick, and read the counts. The event should show up
under `done`.

A record past its deadline behind a dead event waits for the requeue.
Its sweeper leaves it alone while an event of it is unfinished, and
counts it under `stuck` instead of giving up on it or polling again.
Once the event is requeued and handled, the next run applies the
deadline.

An order is also counted under `stuck` once it is two days old and
still open, with or without a dead event: the broker should have said
something final long before, so the sweeper stops asking. No operator
can cancel an order in v0.4, because there is no staff screen for it.
An engineer ends it with a script. It first asks the broker to cancel
the order, under the cancel's key `order-cancel:<orderId>`, as
`cancelOrderAtBroker` does, so a cancel the broker already took is not
sent twice. Then it takes in the broker's answer with `applyBrokerOrder`
(`src/server/orders/progress.ts`), which posts the fills that came
first, releases what is left and ends the order. Taking in a report
that still says the order is open ends nothing, so never skip the
cancel.

```ts
// end-order.ts, next to the other scripts. Not committed.
import './load-env'

import { closeDb, getDb, withTx } from '~server/db/client'
import { applyBrokerOrder } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'
import { brokerProvider } from '~server/providers/broker'
import { providerKey } from '~server/providers/key'

async function main() {
  try {
    await withTx(getDb(), async (tx) => {
      const order = await lockOrder(tx, '<order id>')
      if (!order?.providerRef) throw new Error('No such order at the broker.')
      const report = await brokerProvider.get().cancelOrder({
        ref: order.providerRef,
        key: providerKey('order-cancel', order.id),
        now: new Date(),
      })
      await applyBrokerOrder(tx, order, report)
    })
    console.log('Done. Read the order to see where it ended.')
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
```

```bash
pnpm exec tsx --conditions=react-server scripts/end-order.ts
```

An order left `created` behind a dead `order.created` event is not
counted: no sweeper looks at an order before the broker has it, and
its money stays locked. The dead event shows in the counts of the run
it died in and in the queue. Requeue it as above, and the order goes on
from where it stopped.

A conversion left `locked` behind a dead `conversion.created` event is
not counted either, for the same reason. Requeue it as above, and the
conversion goes on from where it stopped. A conversion that is
`submitted` is counted under `stuck` when its poll is held back by a
dead event, and once it has been polled for a day, when polling stops.
Ask the issuer where it stands, then fix the cause and set the
conversion's `polling_since` back to now so that polling takes it up
again, or have an engineer end it. Leave `created_at` alone: it is the
date the customer sees, and it orders their list.

```sql
-- Poll a conversion again, from now, for up to a day
UPDATE conversions
   SET polling_since = now(), next_attempt_at = now()
 WHERE id = '<conversion id>' AND state = 'submitted';
```

For transfers, `transfers.status_checks` counts as stuck every transfer
with a dead event that background work would otherwise move:

- one still under way (`created`, `submitted`, `pending`, `submitting`),
- a held withdrawal whose decision event died. The customer sees it in
  review, its money stays locked, and nothing times out: the hold was
  decided, and the transfer waits for that event,
- a settled bank transfer behind a dead event, also when the dead
  event is the last check of the window and no later check is queued.
  Its checks stop with the dead event, and a return the bank sends
  meanwhile is not booked: the money stays in the customer's available
  balance until the event is requeued.
- a settled bank transfer whose status answers cannot be read
  (`failure_reason = 'STATUS_UNREADABLE'`). The watch for a return goes
  on, also after the window, and each run counts it. Look at the
  audit row and the log for the error, fix the cause (a bad provider
  setting, an adapter bug) and the next readable answer clears it. A
  return the bank sent in the meantime is booked then.
- every parked transfer, see below.

```sql
-- The transfers a dead event holds back
SELECT t.id, t.kind, t.state, t.completed_at, e.event_id, e.type
  FROM transfers t
  JOIN outbox_events e
    ON e.aggregate_type = 'transfer' AND e.aggregate_id = t.id::text
 WHERE e.status = 'dead'
 ORDER BY t.created_at;
```

### A parked transfer

A transfer is parked, with its money still locked, after an hour or two
of any provider outage (`PROVIDER_RETRIES_EXHAUSTED`), after 40 status
checks without a final answer (`STATUS_CHECKS_EXHAUSTED`), on an answer
that cannot be read (`STATUS_UNREADABLE`), on a late return the
customer cannot cover (`LATE_RETURN_UNCOVERED`), and when a held
withdrawal is cleared for a customer who is no longer active or has
lost the customer role (`CUSTOMER_NOT_PAYABLE`). Nothing moves it but a
person. Every run counts each parked transfer under `stuck`.

```sql
-- Parked transfers, with why and from where
SELECT id, kind, rail, amount, parked_from, failure_reason, updated_at
  FROM transfers
 WHERE state = 'parked'
 ORDER BY updated_at;

-- When and why each was parked, and what was said
SELECT at, entity_id, after
  FROM audit_log
 WHERE action = 'transfers.transfer.parked'
 ORDER BY id DESC
 LIMIT 50;
```

Find out first what happened at the provider. Before you send a
withdrawal back to `submitting`, check the customer: their `status` must
be `active` and their user must hold the `customer` role. If not, the
payout handler parks it again with `CUSTOMER_NOT_PAYABLE` and sends
nothing. A withdrawal parked at `submitting` may follow a payout the
provider took (its park detail says `providerMayHave: true`): ask the
provider for a payout under `payout:<transfer id>` and settle the
transfer if there is one. Fail it only when there is none; failing a
payout the provider took pays the customer twice. Then move it with
`unparkTransfer`, which locks the move, writes the transition and an
audit row at high severity (`transfers.transfer.unparked`):

```ts
// unpark.ts, next to the other scripts. Not committed.
import './load-env'

import { closeDb, getDb, withTx } from '~server/db/client'
import { lockTransfer, unparkTransfer } from '~server/transfers/moves'

async function main() {
  try {
    await withTx(getDb(), async (tx) => {
      const transfer = await lockTransfer(tx, '<transfer id>')
      if (!transfer) throw new Error('There is no such transfer.')
      await unparkTransfer(tx, transfer, {
        // Where to: the state it was parked from (to carry on), or an end
        // from the table in docs/flows/withdrawal.md and deposit.md
        to: 'failed',
        actor: { type: 'operator', id: '<your user id>' },
        reason: 'PROVIDER_FAILED', // for an end; leave out to carry on
        now: new Date(),
      })
    })
    console.log('Moved.')
  } finally {
    await closeDb()
  }
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
```

```bash
pnpm exec tsx --conditions=react-server scripts/unpark.ts
```

A move that the table does not allow throws and writes nothing. Back to
`parked_from` carries on where it stopped. `settled` is for money that
did move, and `failed` or `returned` give the money back.

Handlers are written to be run again: database effects commit with the
event, and a provider call carries a key made from the record and the
step (`payout:<transferId>`), the same under any event. Requeueing an
event that had in fact gone through at the provider is therefore safe.

## 4. Nothing is dead and nothing moves

- **Is anything calling the tick?** Check the last runs of the `Tick`
  workflow, and that its `SITE_URL` variable and `CRON_SECRET` secret
  are set. Without them the job passes and calls nothing. The
  platform's daily cron is listed in `vercel.json`.
- **Is the row due?** A flow that waits for a provider stores a
  `next_attempt_at`. A sweeper only picks up rows whose time has come.
- **Is a claim stale?** An event stuck in `processing` is taken back by
  the next run once its claim is two minutes old. If it stays, a
  connection is holding its row lock: look for a long transaction in
  `pg_stat_activity`.
