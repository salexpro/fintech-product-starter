# Runbook: background work is stuck

A transfer stays pending, an order never fills, the queue grows. If an alert sent
you, start at [its runbook](alerts.md).

Background work is the outbox plus the sweepers, run by `/api/cron/tick` and by a
kick after each write ([ADR 0006](../adr/0006-postgres-outbox.md),
[ADR 0007](../adr/0007-background-work-on-serverless.md)). If it is doing harm
right now, go straight to [the emergency stop](#2-the-emergency-stop).

## 1. Look before you touch

Open `/ops/outbox`:

- **Dead events** come first. Each one blocks every later event of its record, on
  purpose, since a flow never skips a step. One dead event explains all the
  `pending` ones behind it.
- **The oldest pending event.** Older than a few minutes, with no stop on, means
  that nothing runs the work. Go to
  [step 4](#4-nothing-is-dead-and-nothing-moves).
- **An event's page** has the last error, the number of tries and a link to the
  record. Paste a record's id into the filter to see all its unfinished events.

In the log, search `outbox.handler.failed` by `eventId` for every try of one
event, or by `type` to see whether a handler fails for everyone. The cause comes
first, then what it came through. Query parameters are left out because they can
hold customer data, so look the values up in the record.

### Ask a run what it did

Run the Tick workflow by hand in GitHub Actions. Its log has the answer, and the
production secret stays where it is. Locally:

```bash
curl --request POST \
  --header "Authorization: Bearer $CRON_SECRET" \
  http://localhost:3000/api/cron/tick
```

| You see                            | It means                                                           |
| ---------------------------------- | ------------------------------------------------------------------ |
| `503 CRON_NOT_CONFIGURED`          | The deployment has no `CRON_SECRET`                                |
| `401`                              | Wrong secret                                                       |
| `stopped: true`                    | The emergency stop is on                                           |
| `outOfTime: true`, again and again | More work than a run can do. Call it more often                    |
| `retried` above zero               | A handler failed and will run again                                |
| `dead` above zero                  | An event used its last try in this run. See step 3                 |
| `stuck` above zero                 | A record needs you: parked, past its deadline, behind a dead event |
| `stuck` of `ledger.tigerbeetle`    | The two ledgers differ. See [its runbook](tigerbeetle.md)          |
| A sweeper with `status: failed`    | It threw. Search `work.sweeper.failed`                             |
| `alerts` with `status: failed`     | The watch itself threw. Search `work.alerts.failed`                |

`dead` counts this run only. No count includes an order or a conversion whose very
first event died, with its money locked. Only the list of dead events has it.

Without the console, ask Postgres:

```sql
-- What is failing, and why
SELECT event_id, type, aggregate_type, aggregate_id, status, attempts, last_error
  FROM outbox_events
 WHERE status = 'dead' OR (status = 'pending' AND attempts > 0)
 ORDER BY id;

-- What happened to one record
SELECT from_state, to_state, reason, actor_type, created_at
  FROM state_transitions
 WHERE aggregate_type = 'transfer' AND aggregate_id = '<id>'
 ORDER BY id;
```

## 2. The emergency stop

Use it when a provider answers nonsense or a release posts wrong journals. An
admin presses **Turn on the emergency stop** on `/ops/outbox`. To stop only one
kind of event, press **Pause** next to its type.

While it is on, no event is handled and no sweeper runs, on any instance. A
handler that has already started finishes. Nothing is lost: work queues up and
runs in order afterwards.

**It does not stop customers.** They can sign in and submit, and a withdrawal
still locks its money. It just goes nowhere. Bank statements are not imported
either.

An alert goes out after 30 minutes. Turn it off once the cause is fixed.

## 3. A dead event

33 tries over one to two hours have failed. It will not run again by itself.

1. Find the cause: the last error on the event's page, the full one in the log.
2. Fix it. A bug needs a release, an outage has to be over. Requeueing without a
   fix takes another hour or two and dies again.
3. An admin presses **Requeue**. That frees the events behind it as well.
4. Reload. It should be done within moments. Pending with one more try means the
   cause is still there.

Requeueing is safe even if the provider did act the first time. Its calls carry a
key made from the record and the step, such as `payout:<transferId>`, and not from
the event.

Two kinds cannot wait:

- **"Mail about a recovery due"** and **"Mail about new backup codes due"** warn an
  owner that someone got into their account. The hold on their money runs out
  whether the mail went or not. If it cannot go out in time, call them. The event
  has the id.
- **"Link to a new password asked for"** means nobody can reset a password. Fix the
  mail service first. A request older than three hours sends nothing when
  requeued, so those customers have to ask again.

### A stuck order

An order still open two days after it was placed, or behind a dead event. Requeue
the event if there is one. Otherwise an admin opens the order from the Stuck view
of `/ops/orders` and presses **Cancel at the broker**. Fills that came first are
booked and the rest of the lock goes back ([details](../ops.md#orders)). If the
order stays open, the broker has not acted yet: try again later.

### A stuck conversion

Requeue its dead event if it has one. If a day of polling ran out, find out from
the issuer what happened, get that fixed, and press **Ask the issuer again** on
`/ops/conversions`. If the issuer will never answer, an engineer has to end it.
There is no button for that.

### A transfer behind a dead event

Requeue the event. Two cases cost money while you wait:

- **A settled transfer whose status check died.** If the bank sends the money back
  now, nobody books it. For a deposit, the customer can go on spending it.
- **A settled transfer whose answers cannot be read** (`STATUS_UNREADABLE`). The
  same risk, and usually a provider setting or an adapter bug. The next readable
  answer clears it.

### A parked transfer

The app gave up on a transfer and left its money locked. Only you can move it on.
An admin opens it under **Transfers**, **Parked**.

| Reason                       | What happened                                                   |
| ---------------------------- | --------------------------------------------------------------- |
| `PROVIDER_RETRIES_EXHAUSTED` | The provider was down for an hour or two                        |
| `REFUSED_ON_RETRY`           | It refused a retry. The first try may have gone through         |
| `STATUS_CHECKS_EXHAUSTED`    | 40 checks and no final answer                                   |
| `STATUS_UNREADABLE`          | It answered something the adapter cannot read                   |
| `LATE_RETURN_UNCOVERED`      | The bank took a deposit back and the customer has spent it      |
| `CUSTOMER_NOT_PAYABLE`       | The account is frozen, closed or lost its customer role         |
| `DESTINATION_REMOVED`        | The customer deleted the address after a try that may stand     |
| `TRAVEL_RULE_NOT_SATISFIED`  | A send got to the payout without a satisfied Travel Rule record |

1. **Ask the provider what really happened**, by the reference on the page or, if
   there is none, by the key shown as "Asked under". Never skip this for a payout
   the provider may have taken. Failing it gives the customer the money back, and
   if the bank paid as well, they have it twice.
2. **Choose the way out.** The page offers only what this transfer allows.

   | Way out         | When                                             | The money                                |
   | --------------- | ------------------------------------------------ | ---------------------------------------- |
   | Carry on        | The cause is gone                                | Stays put. Work resumes at the same step |
   | Mark settled    | The provider confirms it went through            | The settlement is posted                 |
   | Mark failed     | The provider confirms it did not, or it must not | Undone. A withdrawal's lock is released  |
   | Mark returned   | The bank sent a deposit back                     | Undone                                   |
   | Keep it settled | A late return you decide to absorb               | The customer keeps it, you take the loss |

3. **Give the reason and your code.** Large amounts then go to a second approver
   ([rules](../ops.md#resolving-a-parked-transfer)).

Traps:

- Carry on asks the provider again under the same key, so it is safe after an
  outage. It parks again at once for a customer who still cannot be paid, a
  removed address or a missing Travel Rule record. For the last two, ask the
  custodian, then settle or fail.
- A deposit parked with `REFUSED_ON_RETRY` that the bank did take cannot be booked
  from the console. Do not fail it until the customer has the money.
- A late return cannot be marked returned until the customer has the money again.
  Keeping it settled is final. The bank is not asked again.

## 4. Nothing is dead and nothing moves

- **Is the stop on,** or the pause of a type?
- **Does anything call the tick?** Look at the last runs of your scheduler. The
  Tick workflow passes without calling anything when `SITE_URL` or `CRON_SECRET`
  is not set.
- **Is the row due?** Sweepers skip rows whose `next_attempt_at` is in the future.
- **Is an event stuck in `processing`?** The next run takes it back after two
  minutes. If not, a connection holds its lock
  ([how to end it](alerts.md#background-work-does-not-get-to-everything)).

## 5. A webhook endpoint that keeps failing

No money waits on this. The other system just hears nothing.

1. Open the endpoint on `/ops/integrations` and look at its failed deliveries. Each
   try has a short reason.
2. **"No answer in time"? Pause it now.** Each such try holds a database connection
   for five seconds and delays the next run, the money's work included. An
   endpoint that fails fast can wait, but pause it too if it will be down for a
   day.
3. Tell its owner. If the address is not public, do not try to make it pass: the
   URL points inside a network.
4. Once it is fixed, resume it. Waiting deliveries go out on the next run. Press
   **Send again** on the failed ones.
5. Events from while it was paused made no delivery. The other system reads them
   from the events list
   ([catching up](../integrations.md#catching-up-by-the-events-list)).

"The signing secret could not be read" on every endpoint means `AUTH_SECRET` was
replaced. [Rotate each secret](secret-rotation.md#auth_secret).

A delivery that waits and never goes out has a dead event of the type
`integrations.deliver`. Requeue that.

## Without the console

For an engineer, when the app is down. Never `UPDATE` these tables: the functions
write the journals, the transition and the audit row together. Save this as
`scripts/fix.ts`, run it with
`pnpm exec tsx --conditions=react-server scripts/fix.ts`, and do not commit it:

```ts
import './load-env'

import { closeDb, getDb, withTx } from '~server/db/client'
import { setSwitch } from '~server/system/switches'

const actor = { type: 'operator', id: '<your user id>' } as const

withTx(getDb(), async (tx) => {
  await setSwitch(tx, {
    key: 'outbox_paused',
    value: true, // false turns it off
    actor,
    note: 'HANDLERS_DOING_HARM',
  })
}).finally(closeDb)
```

Swap the call for your case.

**Requeue**, from `~server/outbox/requeue`. It returns false if the event is not
dead:

```ts
await requeueDead(tx, { eventId: '<id>', actor, note: 'FIX_RELEASED' })
```

**End an order at the broker**, from `~server/orders/store` and
`~server/orders/progress`. It writes no audit row of who asked, so note that in
the incident:

```ts
const order = await lockOrder(tx, '<id>')
if (order) await cancelAtBroker(tx, order)
```

**Resolve a parked transfer**, from `~server/transfers/moves`. It refuses an exit
the state does not allow. It does not ask for a second approver, and does not
check that you asked the provider or that the customer can be paid. That is on
you:

```ts
const transfer = await lockTransfer(tx, '<id>')
if (transfer) {
  await unparkTransfer(tx, transfer, {
    to: 'failed',
    actor,
    reason: 'CONFIRMED_WITH_PROVIDER', // from TRANSFER_RESOLVE_NOTES
    detail: { note: 'CONFIRMED_WITH_PROVIDER' },
    now: new Date(),
  })
}
```

With the ledger in TigerBeetle, call `closeLedger()` from
`~server/ledger/tigerbeetle/client` at the end too, or the script never exits.
