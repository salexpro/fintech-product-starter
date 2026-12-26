# Runbook: background work is stuck

Use this when something that should have moved on has not: a transfer
that stays pending, an order that never fills, a queue that grows. If an
alert sent you here, [its own page](alerts.md) says what each one means.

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
  its attempts, its last error in words (a failed provider call says
  its code, never what the provider said), the ids of its payload, and
  who requeued it before.

The record's story is in the audit log screen, `/ops/audit`, for the
roles that read it: open a row and follow "Everything about this
record". The ledger screen, `/ops/ledger`, says whether the ledger
still balances.

Use the tick route and the queries below when the console is not
there, or to see what one run did.

### Ask a run what it did

The tick route runs background work once and answers with counts. On a
deployment, run the Tick workflow by hand in the repository's Actions:
its log shows the answer, and the deployment's secret never leaves
GitHub. On this machine, call it with the `CRON_SECRET` of your own
`.env.local`:

```bash
curl --request POST \
  --header "Authorization: Bearer $CRON_SECRET" \
  http://localhost:3000/api/cron/tick
```

```json
{
  "stopped": false,
  "outOfTime": false,
  "alerts": { "status": "done", "opened": 0, "closed": 0, "sent": 0 },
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
| `alerts` with `status: failed`     | The watch threw, so nothing new is found. Search the log for `work.alerts.failed`        |
| `outOfTime: true`, again and again | There is more work than a run can do. Call the tick a few more times                     |
| `retried` above zero               | A handler failed and will be tried again. See "Read the failures"                        |
| `dead` above zero                  | An event used its last attempt. See step 3                                               |
| A sweeper with `status: failed`    | It threw. Search the log for `work.sweeper.failed` and its name                          |
| `stuck` above zero                 | A record needs a person: past its deadline, or parked. See step 3                        |
| `stuck` of `ledger.tigerbeetle`    | TigerBeetle and Postgres do not agree. See [its runbook](tigerbeetle.md)                 |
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
limit, as they did before background work existed. It also takes the
names out of old business applications that ended unverified, a hundred
at a time ([flow](../flows/business-onboarding.md#names-and-how-long-they-are-kept)),
and deletes the names in old Travel Rule records and removed addresses,
five hundred at a time
([flow](../flows/travel-rule.md#names-and-how-long-they-are-kept)). That is fine while
the job runs every day. After a long gap, with many rows to remove,
those two statements can take a while and hold their locks for that
long: run the daily job at a quiet time, or delete in batches by hand
first.

Turn it on when background work does harm and has to stop now:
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
   `/ops/outbox`, dead ones first. Its page has the last error in
   words, and the log has the whole error for every attempt (see "Read
   the failures").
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

**"Mail about a recovery due" cannot wait long.** It tells an owner that
somebody got back into their account, and the time in which nothing leaves it
runs out without the mail too. In the audit log, "Got back into an account"
from the same moment says whose account it is. If the mail will not go out in
time, or the address is refused, call them. "Mail about new backup codes due" is
the same for new codes. The page of the event has the person's id.

**"Link to a new password asked for" is about everybody.** The mail service was
down for an hour or more, or does not take the key, so nobody who forgot their
password gets back in. Put that right first. The first person will have asked
again by then: a request older than three hours sends nothing when it is
requeued. The error can be that the request ran out before a mail could go out.
The log lines `outbox.handler.failed` of the tries before it have the reason.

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

Handlers are written to be run again: database effects commit with the
event, and a provider call carries a key made from the record and the
step (`payout:<transferId>`), the same under any event. Requeueing an
event that had in fact gone through at the provider is therefore safe.

A record past its deadline behind a dead event waits for the requeue.
Its sweeper leaves it alone while an event of it is unfinished, and
counts it under `stuck` instead of giving up on it or polling again.
Once the event is requeued and handled, the next run applies the
deadline.

### A stuck order

An order is counted under `stuck` once it is two days old and still
open, with or without a dead event: the broker should have said
something final long before, so the sweeper stops asking. An admin
ends it from the console: open `/ops/orders`, where the Stuck view
lists the very orders the sweeper counts, open the order, and press
**Cancel at the broker** with a code and a reason
([docs/ops.md](../ops.md#orders)). The console asks the broker to
cancel the order under the cancel's key, `order-cancel:<orderId>`, as
`cancelAtBroker` (`src/server/orders/progress.ts`) does for every
cancel, so a cancel the broker already took is not sent twice. Then it
takes in the broker's answer with `applyBrokerOrder`, which posts the
fills that came first, releases what is left and ends the order, and
it writes an audit row with who asked and why. The order's page shows
where it ended. When the answer to the cancel still says the order is
open, the console asks the broker where it stands and takes that in.
An order still open after that stays open: look again later, and press
again once the broker has acted. The same cancel is sent.

The console refuses an order the sweeper still asks about, and says
how long that has left. An order a dead event holds back can be ended
at any age, since the sweeper leaves it alone: end it at the broker,
or requeue the event once its cause is fixed (step 3). A dead event
requeued after the order ended finds it ended and does nothing.

Without the console, as when the app cannot be reached, an engineer
does the same with a script. It calls the same function, so it sends
the same cancel under the same key, and it never skips the cancel.

```ts
// end-order.ts, next to the other scripts. Not committed.
import './load-env'

import { closeDb, getDb, withTx } from '~server/db/client'
import { cancelAtBroker } from '~server/orders/progress'
import { lockOrder } from '~server/orders/store'

async function main() {
  try {
    await withTx(getDb(), async (tx) => {
      const order = await lockOrder(tx, '<order id>')
      if (!order) throw new Error('There is no such order.')
      await cancelAtBroker(tx, order)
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

The script writes no audit row of its own, so note in the incident
who ran it and why.

An order left `created` behind a dead `order.created` event is not
counted: no sweeper looks at an order before the broker has it, and
its money stays locked. The dead event shows in the counts of the run
it died in and in the queue. Requeue it as above, and the order goes on
from where it stopped.

### A stuck conversion

A conversion that is `submitted` is counted under `stuck` when its poll
is held back by a dead event, and once it has been polled for a day,
when polling stops. Open `/ops/conversions`, where the Stuck view lists
the very conversions the sweeper counts, and open the conversion. For
a dead event, requeue it as above. For a day of polling that ran out,
ask the issuer where it stands and fix the cause. Then an admin
presses **Ask the issuer again** with a reason
([docs/ops.md](../ops.md#conversions)).
That sets `polling_since` to now and queues the first poll, so the next
run asks the issuer, and polling goes on for up to a day. It writes an
audit row with who and why. It leaves `created_at` alone: that is the
date the customer sees, and it orders their list. If the issuer will
never answer, have an engineer end it.

Without the console, the same by hand. The sweeper then queues the
poll on its next run, so the issuer is asked on the run after that. No
audit row is written, so note in the incident who did it and why.

```sql
-- Poll a conversion again, from now, for up to a day
UPDATE conversions
   SET polling_since = now(), next_attempt_at = now()
 WHERE id = '<conversion id>' AND state = 'submitted';
```

A conversion left `locked` behind a dead `conversion.created` event is
not counted, as for an order left `created`: requeue the event, and the
conversion goes on from where it stopped.

### A transfer behind a dead event

`transfers.status_checks` counts as stuck every transfer with a dead
event that background work would otherwise move:

- one still under way (`created`, `submitted`, `pending`, `submitting`,
  `exchanging`),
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

In the console, the line "Stuck transfers" on the home counts them
together with the parked ones, and leads to the Stuck view, which has
both. The outbox screen lists their dead events, and each event's page links to its
transfer. Requeue the event once its cause is fixed, as above. Without
the console:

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
of any provider outage (`PROVIDER_RETRIES_EXHAUSTED`), when the
provider refuses it on a retry (`REFUSED_ON_RETRY`), after 40 status
checks without a final answer (`STATUS_CHECKS_EXHAUSTED`), on an answer
that cannot be read (`STATUS_UNREADABLE`), on a late return the
customer cannot cover (`LATE_RETURN_UNCOVERED`), and when a held
withdrawal is cleared for a customer who is no longer active or has
lost the customer role (`CUSTOMER_NOT_PAYABLE`). A send is also parked
when its customer removed the address after a try that may have reached
the custodian (`DESTINATION_REMOVED`), and when it has no satisfied
Travel Rule record (`TRAVEL_RULE_NOT_SATISFIED`). Carrying on parks
either again: ask the custodian, then settle or fail it. Nothing moves a
parked transfer but a person. Every run counts each parked transfer under `stuck`.

Resolve it in the ops console, as an admin: **Transfers**, the
**Parked** view, then the transfer. The one that has waited longest is
on top.

1. **Read why it was parked.** The line under the heading says why and
   from which state, and since when. The timeline shows the moves
   before it, and the events show the last error in words.
2. **Find out what happened outside.** Ask the provider about the
   transfer, by the reference on the page, or, when there is none,
   by the key it is asked under (`deposit:<id>` or `payout:<id>`, shown
   as "Asked under"). A payout parked at `submitting` whose page says
   the provider may have taken it needs that answer first: settle it if
   the provider holds the payout, and fail it only if it does not.
   Failing a payout the provider took pays the customer twice, so the
   console then fails it only with the note "Confirmed with the
   provider". A payout that never reached the provider cannot be
   marked settled. A deposit parked at `created` because the
   retries ran out is carried on, also when the bank took it: the bank
   answers with the same record. One parked with `REFUSED_ON_RETRY`
   that the bank did take cannot be booked from the console. Do not
   mark it failed until the customer has the money, credited or sent
   back.
3. **For a withdrawal that goes back to the payout, check the
   customer.** The page says whether they can be paid right now. If
   not, carrying on parks it again with `CUSTOMER_NOT_PAYABLE` and sends
   nothing. Fix the account first, or end the transfer.
4. **Choose the way out.** Only the ones the transfer allows are
   offered, each with a line on what it does:

   | Way out       | When                                                                  | The money                                                    |
   | ------------- | --------------------------------------------------------------------- | ------------------------------------------------------------ |
   | Carry on      | The cause is gone: the provider is up, the customer can be paid again | Stays where it is. It moves on from the step it stopped at   |
   | Mark settled  | The provider confirms the money arrived or left                       | The settlement is posted                                     |
   | Mark failed   | The provider confirms it did not happen, or it must not               | What was posted is undone. A withdrawal's lock is given back |
   | Mark returned | The bank sent a deposit back                                          | What was posted is undone                                    |

   A deposit parked at `settled` (a late return the customer could not
   cover) can be kept settled, or marked returned once the customer has
   the money again. Kept settled, the customer keeps the money and the
   platform bears the loss. That is final: the bank is not asked about the
   deposit again. From the amount of
   `SECOND_APPROVAL_FROM` on it takes a second person, and so does
   carrying on after `CUSTOMER_NOT_PAYABLE`, or with a payout whose account
   was frozen since the customer asked.
   While they do not, the console refuses the return with
   `INSUFFICIENT_FUNDS` and changes nothing.

5. **Say why, and confirm with a code.** The note comes from a fixed
   list. Each resolve asks for a fresh authenticator code
   (`ops:transfer:resolve`, one request).

The move, the journals, a transition with you as its actor and an audit
row at high severity (`transfers.transfer.unparked`) are written
together. A way back to a hand-over (`created`, `submitting`) gets a new
event, and the provider is asked again under the key of the step, so a
provider that took it the first time answers with that same record. If
someone changed the transfer while you looked, the console loads it
again and says so. Nothing was changed.

#### When the console is down

The same move from a script, as an engineer. Read the transfer first:

```sql
-- Parked transfers, with why, from where and since when
SELECT id, kind, rail, amount, parked_from, failure_reason, parked_at
  FROM transfers
 WHERE state = 'parked'
 ORDER BY parked_at;

-- When and why each was parked
SELECT at, entity_id, after
  FROM audit_log
 WHERE action = 'transfers.transfer.parked'
 ORDER BY id DESC
 LIMIT 50;
```

Check the customer before you send a withdrawal back to `submitting`:
their `status` must be `active` and their user must hold the `customer`
role. Then move it with `unparkTransfer`, which checks the way out and
writes the move, the transition and the audit row:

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
        // A note from TRANSFER_RESOLVE_NOTES, as the console sends it
        reason: 'CONFIRMED_WITH_PROVIDER',
        detail: { note: 'CONFIRMED_WITH_PROVIDER' },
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

A move that the table does not allow throws and writes nothing.

## 4. Nothing is dead and nothing moves

- **Is the queue moving?** `/ops/outbox` says how long the oldest
  pending event has waited, and whether the emergency stop or the pause
  of a type is on. A wait of more than a few minutes with no stop means
  nothing runs the work.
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

## 5. A webhook endpoint that keeps failing

Each try of a webhook is its own outbox event, and a delivery that ran
out of tries is `failed` on its endpoint, not in the dead list. A try
that an error in the app stops, a bug or the database, is run again by
the outbox, and its last attempt counts it as a failed try ("An error
in this app stopped the try") instead of dying, so the delivery goes on
by its own schedule. Nothing about money waits on it. What waits is
the other system, which hears nothing new.

One case still leaves a try dead in the outbox: a worker that stopped
while it ran the event's last attempt. The event is then taken back as
dead, and its delivery stays `waiting` behind it, which Send again
refuses as waiting already. Requeue the event on `/ops/outbox`
(filter by the type `integrations.deliver` and paste the delivery's id),
and the try runs again ([a dead event](#3-a-dead-event)).

1. **Look.** `/ops/integrations` lists each endpoint with how many of
   its deliveries wait and how many failed. Open the endpoint, filter
   its deliveries by Failed, and open one. Its tries say what went
   wrong, in a short reason: an error status from the endpoint, no
   answer in five seconds, a redirect, a name that does not resolve, an
   address that is not public, a certificate, a secret that could not
   be read, or an error in this app. The log of each failed try is the line
   `webhook.delivery.failed`, with the delivery and endpoint ids, never
   the URL.
2. **Tell the owner of the other system**, with the reason and the time
   of the last try. An error status or a timeout is theirs to fix. An
   address that is not public means the URL leads inside a network:
   ask whether it changed, and do not try to make it pass.
3. **Pause the endpoint early if it hangs**, with "No answer in time"
   on its tries. Each such try holds a database connection and two row
   locks for its five seconds, delays the next run of background work,
   the money's included, by as long, and keeps the webhooks of other
   endpoints waiting behind it. An endpoint that answers at once with
   an error costs little: pause it if it will be down for more than a
   day. While it is paused, no delivery is made for new events, and the
   ones that wait stay waiting.
4. **When it is fixed**, resume it: the deliveries that waited go out
   on the next run. Press **Send again** on each failed delivery that
   the other system still needs. It keeps the same `webhook-id`, so a
   receiver that got it after all skips it.
5. **For the events in between**, the other system reads the partner
   API's events list from the last cursor it stored
   ([catching up](../integrations.md#catching-up-by-the-events-list)).
   That covers what was published while the endpoint was paused, which
   Send again cannot.

When every try of every endpoint fails with "The signing secret could
not be read", `AUTH_SECRET` was replaced. Rotate each endpoint's
secret, with no overlap, and give the new one to its receiver
([rotating a secret](secret-rotation.md#auth_secret)).
