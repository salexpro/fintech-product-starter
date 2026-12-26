# Deposit

A customer brings dollars in from a linked bank account. The money shows
as pending once the bank has taken the instruction, and as available
once the bank says it has arrived. Nothing is shown as done before the
ledger says so ([ADR 0012](../adr/0012-no-optimistic-ui-for-money.md)).

- Rules: `src/domain/transfers`
- Writes, handlers and sweepers: `src/server/transfers`
- The bank: the `rails` provider, [docs/providers/rails.md](../providers/rails.md)
- Routes: `POST /api/v1/deposits`, `GET /api/v1/transfers`,
  `GET /api/v1/transfers/{transferId}`, `GET /api/v1/funding-sources`
- Screens: `/app/deposit`, `/app/transfers`, `/app/transfers/{id}`

## The steps

```mermaid
stateDiagram-v2
    [*] --> created: POST /api/v1/deposits
    created --> submitted: the bank takes it
    created --> failed: the bank refuses the first try
    submitted --> pending: the bank says it is on its way
    submitted --> settled
    pending --> settled: the money arrived
    submitted --> returned: sent back before it settled
    pending --> returned
    submitted --> failed: the bank reports it failed
    pending --> failed
    settled --> returned: sent back after it settled
    settled --> parked: sent back, and the money was spent
    created --> parked: the retries ran out, or one was refused
    submitted --> parked
    pending --> parked
```

| State       | What it means                                       | Ledger                                  |
| ----------- | --------------------------------------------------- | --------------------------------------- |
| `created`   | The customer asked. Nothing was sent yet            | Nothing                                 |
| `submitted` | The bank took the instruction                       | `deposit.initiated`: pending on both    |
| `pending`   | The bank says the money is on its way               | As before                               |
| `settled`   | The money arrived. It cannot leave for some days    | `deposit.settled`: pending to available |
| `returned`  | The bank sent it back. An end                       | Both journals reverted                  |
| `failed`    | The bank refused it or reported it failed. An end   | Whatever was posted is reverted         |
| `parked`    | Background work stopped. A person decides what next | Left as it was                          |

`settled` is not an end. A bank can still send a deposit back after it
arrived, days or weeks later, so the app keeps asking until the return
window has passed. See [the return window](#the-return-window).

### Leaving `parked`

Only a person moves a transfer out of `parked`, from the ops console
at `/ops/transfers` ([docs/ops.md](../ops.md#transfers)). The console
calls `unparkTransfer` in `src/server/transfers/moves.ts`, after its
gate and a check of the row's `version`. A parked transfer remembers
the state it was parked from in `parked_from`, and when, in
`parked_at`, which it keeps after it moves on. It may go only:

- **back to that state**, to carry on where it stopped. Never further
  on: a withdrawal parked before screening is never sent to the payout.
  The count of status checks starts again, so a deposit parked when its
  checks ran out is not parked again at once, and its new checks are
  keyed apart from the old ones.
- **on to an end** the person knows of from outside: `settled` where
  the provider had the transfer, such as a payout the bank made after
  all, or `failed` and `returned`, which undo what was posted.

| Parked from | May go to                                            |
| ----------- | ---------------------------------------------------- |
| `created`   | `created`, `failed`                                  |
| `submitted` | `submitted`, `settled`, `returned`, `failed`         |
| `pending`   | `pending`, `settled`, `returned`, `failed`           |
| `settled`   | `settled`, `returned` (a late return not yet booked) |

Each such move is recorded with the person as its actor and writes an
audit row, `transfers.transfer.unparked`, at high severity. The person
says why, from a fixed list (`TRANSFER_RESOLVE_NOTES`): the note is the
reason of a move to an end, and of the audit row. A move back is
recorded as `RESUMED`, with the note in its detail, and the timeline
does not show the step a second time. The customer sees none of it: a
parked deposit is "processing", or "in review" after a late return,
and then whatever it became.

A transfer sent back to a hand-over, `created`, gets that step's event
anew, under a key of the new round, and the bank is asked again under
the idempotency key of the step, `deposit:<transferId>`. A bank that
took the deposit the first time answers with that same record, so
nothing is pulled in twice.

One case has no good way out yet. When the bank says it did take a
deposit parked at `created`, and refuses it again under its key, the
console cannot book it: from there it goes back or it fails. The money
has to be credited or sent back outside the console.

## The request

`POST /api/v1/deposits` takes an amount as a decimal string and the id
of a linked account. In one transaction it:

1. asks `requireCapability(db, session, 'deposit')`, which also locks
   the customer row against a change of status at the same moment,
2. checks the amount against the fixed limits, 1.00 to 25,000.00
   dollars, then whether the customer's limits for 24 hours and for 30 days
   have room for it, and the account against the list,
3. writes the row as `created`, under the request's idempotency key,
4. records the first transition, an audit row and the
   `transfer.created` event,
5. answers 201 with the transfer, which is `processing`.

Without room it answers 409 `LIMIT_REACHED`, with how much may come in now
and when more may. [What may leave](../limits.md) has the limits.

After the answer, `kickBackgroundWork()` runs a short drain, so the
bank usually has the deposit a moment later. The ledger is not touched
in the request: a deposit is not money until the bank has taken it.

The route is idempotent and names the transfer as its resource. A
replay under the same key answers the stored 201 while the transfer is
under way, and 409 `IDEMPOTENCY_RESOURCE_CLOSED` once it failed or was
returned, so an old success is never sent for money that did not come.
The transfer's id is made from the customer and the key, and the row
keeps the key under the unique index `transfers_idempotency_key`. So the
same key after its idempotency record was purged fails there, and the
route answers 409 `IDEMPOTENCY_CONFLICT`: the key is spent.

## Background work

Each step runs in an outbox handler, under the transfer's row lock.
A handler returns quietly when the transfer has already moved past its
step, since an event can be delivered again.

- **`transfer.created`** hands the deposit to the bank, moves it to
  `submitted` and posts `deposit.initiated`, in one transaction. A
  refusal that will not change fails the transfer, or parks it when an
  earlier try may have reached the bank. The idempotency key
  names the transfer and the step, `deposit:<transferId>`
  (`providerKey`), and never the event: a retry, a requeue or a resume
  under a fresh event reaches the bank's same record, and the bank
  acts once.
- **The status sweeper** (`transfers.status_checks`) finds transfers
  whose `next_attempt_at` is due, with `FOR UPDATE SKIP LOCKED`. For each
  it counts the check, pushes the time forward and appends
  `transfer.status_due` keyed by the number of the check. It never
  calls the bank itself.
- **`transfer.status_due`** asks the bank where the transfer stands and
  acts on the answer: `pending`, `settled` (post `deposit.settled`),
  `returned` (revert) or `failed` (revert).

The first checks come every five seconds, for the person who is
watching, then the wait doubles up to a minute (`statusCheckDelaySeconds`).

### When the bank sends it back

A return reverts what the ledger holds for the transfer, last journal
first, in one post. What was posted is read from the ledger, not
guessed from the state.

The bank's reason is mapped to a code the app knows before it is
stored, `RETURNED_BY_BANK` unless it is one of the app's own, and the
bank's words go in the `detail` of the move for staff
([rails](../providers/rails.md#the-port)). A bank's own return code,
such as `R01-NSF`, never stops the return from being booked.

A return after settlement takes money out of the customer's available
balance. If the customer has spent it, the ledger refuses: a customer
balance never goes below zero. Then the transfer is parked with the
reason `LATE_RETURN_UNCOVERED`, the ledger stays as it was, and an audit
row at `high` severity tells staff. The app never forces a negative
balance. The customer sees the deposit as in review. A person marks it
returned once the customer has the money again, or keeps it settled. Then
the platform bears the loss, and the bank is not asked about it any more.

## The return window

A real bank can send a payment back long after it settled: for a closed
account, a payment the account holder disputes, or one they never
allowed. With no callback in this phase, the only way to learn of a
return is to ask. So the status sweeper keeps asking about a settled
bank transfer until its return window has passed:

- every 30 seconds for the first five minutes, for the person who is
  watching,
- then hourly for the rest of the first day,
- then daily until the window ends, with the last check right at its
  end (`nextReturnCheckAt`).

The window is a setting of the rail, `BANK_RETURN_WINDOW_HOURS`. Unset,
it is 60 days (1440 hours), which fits a real bank, and one hour with
the mock bank, whose late returns come within a minute. That is the
demo's setting. Zero stops the watch at settlement. A send on chain has
no window: once the network confirms it, it is final.

The sweeper applies the end of the window itself. At or after the end,
the check it queues is the last one, and nothing is asked after it. A
check the bank could not answer, even on the outbox's last attempt,
does not count: the watch goes on until a check is answered after the
window closed. So a return the bank sends within the window is always
booked, or parked when the customer has spent the money. While a dead
event holds the watch back, the transfer is counted as stuck (see the
retry lane below).

An answer the app cannot read never ends the watch either. That is an
error that will not pass, such as an invalid request, or a bank that
calls a settled transfer failed. The transfer stays settled, nothing is
undone, and the checks go on at their pace, also after the window
closed, until an answer can be read. The first time, a high severity
audit row (`transfers.transfer.status_unreadable`) says so, and the
transfer carries `STATUS_UNREADABLE` in `failure_reason` and is counted
as `stuck` in every run while its answers stay unreadable. The next
answer that can be read clears the mark. A settled transfer that never
had a provider reference, such as a payout a person settled from a
park, has nobody to ask and starts no watch.

A return within the window takes the amount back out of the customer's
available balance. If they spent it, the ledger refuses and the
transfer is parked (above).

To make that rare, a deposit cannot leave for the first
`DEPOSIT_HOLD_DAYS` days, 5 unless you set it. It can be traded and
converted meanwhile. A return in those days finds the value on the platform,
unless the customer bought shares with it. As dollars it is booked at once,
and as ACUSD it is parked for a person. The hold is much shorter than the
window: 60 days would keep a new customer's first deposit out of reach for
two months. So a return after the hold can still find the money gone. How long to hold,
and for whom, is a decision about risk that each product makes for itself
([what may leave](../limits.md#money-the-bank-can-still-take-back)).

## The retry lane

A bank that is down is not a reason to give up, and not a reason to
keep a customer waiting with no one watching. The lane has four exits:

1. **A retryable failure keeps the transfer where it is.** The handler
   throws, and the outbox tries again with a growing wait.
2. **On the outbox's last attempt the transfer is parked** with the
   reason `PROVIDER_RETRIES_EXHAUSTED`, and the event ends as done. It
   does not die, so nothing is held back behind it. The last attempt is
   the one the handler was registered with (33 by default, about one to
   two hours of retries), read back from the registry. This holds for
   a call to the bank. The one call that is not parked is screening: a
   withdrawal whose screening is down on every attempt has its
   `transfer.created` event die, stays `created` with the money locked,
   and is counted as stuck until a person requeues the event.
3. **A refusal on any try but the first parks the transfer** with
   `REFUSED_ON_RETRY`. An earlier try may have reached the bank, so a
   person asks it before the deposit is ended.
4. **After 40 status checks without an answer** the transfer is parked
   with `STATUS_CHECKS_EXHAUSTED`.
5. **A deposit of a frozen account fails** with `ACCOUNT_FROZEN` when the
   bank was never asked for it. One that an earlier try may have handed over
   goes on, under the same key: the bank may have it, and the money stays in
   the account ([freezing an account](account-freeze.md)).

Under those, a transfer whose event died for any other reason stays
where it is. The status sweeper leaves a transfer alone while an event
of it is unfinished, and counts one held back by a dead event as
`stuck` in the run's result, so the tick and the runbook show it. That
holds for a transfer still under way, and for a settled one still
watched for a return: its checks stop with the dead event, so it is
counted until the event is requeued. Once a person requeues the event,
the transfer goes on from where it stopped
([runbook](../runbooks/stuck-background-work.md)).

A parked transfer is counted as `stuck` too, in every run, until a
person moves it out of `parked`. The console's Parked view lists them,
the one that has waited longest first, and the runbook says how to
choose a way out, with a script for when the console is down.

Nothing is undone when a transfer is parked. The bank may still act on
the instruction, and undoing on a guess could take money back that did
arrive. The customer keeps seeing "processing".

## What the customer sees

The product's states are for the product. A customer is shown one of a
short list, from `displayStateOf`:

| Shown        | When                                                        |
| ------------ | ----------------------------------------------------------- |
| `processing` | `created`, `submitted`, `pending`, and `parked` in the lane |
| `completed`  | `settled`                                                   |
| `returned`   | `returned`                                                  |
| `failed`     | `failed`                                                    |
| `in_review`  | `parked` after a late return the customer could not cover   |

A returned or failed transfer carries a public `failureCode`:
`RETURNED`, `RETURNED_LATE` for a deposit the bank took back after it
had arrived, `DECLINED` when the bank said no, `ADDRESS_REMOVED` for
a send whose address the customer removed before it went out (see the
withdrawal flow), or `NOT_COMPLETED`. The
screen turns it into a title, a message that says first what happened
to the money, and what to do next (`failureCopyFor`). A return before
the money arrived added nothing to the balance. A late return took the
amount back out of it, and says so: the row keeps `settled_at` after a
return for this. The stored reason code stays on the server.

The timeline comes from the transitions log through `toTimeline`. A
move the customer should not read, such as a hand-over or a parked
transfer in the lane, is left out. While the transfer is on its way, the
page adds the step still to come in grey, "Money arrives"
(`transferSteps`), and says how long that usually takes
(`usualSeconds`). One that takes far longer reads "Later than usual".
One in review promises nothing: how that ends is not known.

`/app/transfers/{id}` asks again until the transfer is final, and each
ask also starts a short run of background work. It asks every two
seconds for the first minute after the last step, then every 30 seconds,
and from ten minutes on once a minute, so a transfer in review for days
costs little; coming back to the tab asks at once (`pollInterval`). A
4xx answer stops the asking. A check that fails leaves the transfer on
screen with a line that says so. Once it is final the page stops asking
and reads the balances and the total again. `/app/transfers` asks again
for its first page only, while a transfer on it is under way.

The home page follows along. The deposit is on its list of latest
activity, and the dollars under "What you hold" say "more on its way".
That amount is not in the total before it has arrived. When it has, the
total and its chart are read again, so it counts as money in and never as
a gain (`usePortfolioHistory`).

A completed deposit can still be sent back while its return window
lasts, and only a run of background work books the return. So reading
the transfer, or a page of the list that shows it, still starts a short
run while the window lasts. Locally, with no scheduler calling the
tick, opening the transfer is what brings a late return in.

## Trying it

```bash
pnpm dev
```

Sign in as Jordan Lee, open `/app/deposit`, and deposit `120.00`. The
page shows "Processing", and the home page shows the amount as more on
its way. About 20 seconds later (`MOCK_SETTLE_SECONDS`) the deposit is
completed and the amount is in the total.

Amounts ending in certain cents take the rare paths. See the table in
[docs/providers/rails.md](../providers/rails.md#magic-amounts): `120.13`
comes back before it settles, `120.14` after.

## From server code

The demo seed and scripts create a deposit the way the route does,
without a session:

```ts
import { createDeposit } from '~server/transfers'

await withTx(db, (tx) =>
  createDeposit(tx, {
    customerId,
    amount: 120_00n,
    fundingSourceId: 'fs_demo_checking',
    actor: { type: 'system' },
    trigger: 'system',
    now: new Date(),
  })
)
```

It does not ask whether the customer may deposit. A caller with no
session decides that itself.
