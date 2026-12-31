# Deposit

A customer brings dollars in from a linked bank account. The money is pending
once the bank has the instruction and available once the bank says it arrived.

Rules are in `src/domain/transfers`, writes, handlers and the sweeper in
`src/server/transfers`. The bank is the
[`rails` provider](../providers/rails.md).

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

| State                | Ledger                                               |
| -------------------- | ---------------------------------------------------- |
| `created`            | Nothing. It is not money until the bank has taken it |
| `submitted`          | `deposit.initiated`: pending on both sides           |
| `pending`            | As before                                            |
| `settled`            | `deposit.settled`: pending to available              |
| `returned`, `failed` | Whatever was posted is reverted                      |
| `parked`             | Left as it was, until someone in ops decides         |

`settled` is not an end: a bank can send a deposit back for weeks
([the return window](#the-return-window)).

## The request

`POST /api/v1/deposits` writes the row, its first transition, an audit row and
the `transfer.created` event in one transaction, and answers 201 with a transfer
that is `processing`. An amount is 1.00 to 25,000.00 dollars. Over the
customer's velocity limits for 24 hours or 30 days it is 409 `LIMIT_REACHED`,
with how much may come in and when more may ([limits](../limits.md)).

## Background work

- **`transfer.created`** hands the deposit to the bank under the key
  `deposit:<transferId>`. The key names the transfer and the step and never the
  event, so a requeue reaches the bank's same record.
- **The status sweeper** finds transfers whose `next_attempt_at` is due and
  appends `transfer.status_due`. It never calls the bank itself. Checks come
  every five seconds at first, then the wait doubles up to a minute.
- **`transfer.status_due`** asks the bank and acts on the answer.

A handler returns quietly when the transfer is already past its step, since an
event can be delivered again.

### When the bank sends it back

A return reverts the journals the ledger holds for the transfer, last one first,
in one post. The bank's reason is stored as a code the app knows, or as
`RETURNED_BY_BANK`, with the bank's own words in the move's detail.

A return after settlement takes money out of the available balance. If the
customer has spent it, the ledger refuses, since a customer balance never goes
below zero. The transfer is parked with `LATE_RETURN_UNCOVERED`, and an audit
row at `high` tells staff. The customer reads that the bank took the deposit back,
that the money was already used and that the team will settle it. An admin either marks it returned once the customer
has the money again, or keeps it settled, and then the platform bears the loss.

## The return window

A real bank can send a payment back long after it settled: a closed account, a
disputed payment, one the holder never allowed. Banks do not call this app yet,
so the only way to learn of it is to ask. The sweeper keeps asking about a
settled bank transfer, every 30 seconds for five minutes, hourly for the first
day, then daily, with the last check right at the end of the window.

The window is `BANK_RETURN_WINDOW_HOURS`. Unset, it is 60 days (1440 hours),
which fits a real bank, and one hour with the mock bank, whose late returns come
within a minute. Zero stops the watch at settlement. A send on chain has no
window.

- **A check the bank could not answer does not count.** The watch goes on until
  a check is answered after the window closed, so a return within the window is
  always booked or parked.
- **An answer the app cannot read never ends the watch.** The transfer stays
  settled, gets `STATUS_UNREADABLE` and a high severity audit row, and counts as
  `stuck` until an answer can be read.
- **A transfer without the bank's reference** has nobody to ask, such as a
  payout an admin settled from a park. Reconciliation finds its return
  ([a return nothing can book](../reconciliation.md#a-return-nothing-can-book)).

To make an uncovered return rare, a deposit cannot leave for
`DEPOSIT_HOLD_DAYS`, 5 unless you set it. It can be traded and converted
meanwhile. Holding it for the whole window would keep a new customer's first
deposit out of reach for two months, so a return after the hold can still find
the money gone. How long to hold, and for whom, is a risk decision each product
makes
([money the bank can still take back](../limits.md#money-the-bank-can-still-take-back)).

## The retry lane

A bank that is down is no reason to give up, and no reason to keep a customer
waiting with nobody watching.

1. **A retryable failure** keeps the transfer where it is, and the outbox tries
   again: 33 attempts, one to two hours.
2. **On the last attempt the transfer is parked** with
   `PROVIDER_RETRIES_EXHAUSTED`. The event ends as done, so nothing is held back
   behind it. Screening is the exception: if it is down on every attempt, the
   event of the withdrawal dies, and the transfer stays `created` until the
   event is requeued.
3. **A refusal on any try but the first** parks it with `REFUSED_ON_RETRY`. An
   earlier try may have reached the bank, so ask the bank before you end it.
4. **After 40 status checks** without an outcome it is parked with
   `STATUS_CHECKS_EXHAUSTED`.
5. **The account is frozen.** A deposit the bank was never asked for fails with
   `ACCOUNT_FROZEN`. One it may have goes on, since the money stays in the
   account ([freezing an account](account-freeze.md)).

Parking undoes nothing. The bank may still act on the instruction, and undoing
on a guess could take back money that did arrive.

A parked transfer counts as `stuck` in every run, and so does one held back by a
dead event. [The runbook](../runbooks/stuck-background-work.md) has the way out
of each.

### Leaving `parked`

Only an admin moves a transfer out, from
[`/ops/transfers`](../ops.md#transfers). It can go back to where it stopped,
never further on, or to an end that is known from outside:

| Parked from | May go to                                            |
| ----------- | ---------------------------------------------------- |
| `created`   | `created`, `failed`                                  |
| `submitted` | `submitted`, `settled`, `returned`, `failed`         |
| `pending`   | `pending`, `settled`, `returned`, `failed`           |
| `settled`   | `settled`, `returned` (a late return not yet booked) |

Going back starts the count of status checks again, and asks the bank under the
same key, so nothing is pulled in twice. Each move writes a high severity audit
row with a note from a fixed list.

One case has no way out in the console: the bank says it did take a deposit
parked at `created`, and refuses it again under its key. Credit the money or
send it back outside the console.

## What the customer sees

`displayStateOf` turns the states into a short list: `processing`, `completed`,
`returned`, `failed`, and `in_review` for a late return the customer could not
cover. Any other `parked` transfer reads as `processing`.

A transfer that ended badly carries a public `failureCode`: `RETURNED`,
`RETURNED_LATE`, `DECLINED`, `ADDRESS_REMOVED`, `RECIPIENT_NOT_CONFIRMED` or
`NOT_COMPLETED`. The stored reason stays on the server, and so do the moves the
customer should not read, such as a park.

The page asks again until the transfer is final, and each ask kicks a short run
of background work. Reading a settled deposit does so too while its return
window lasts. Locally, with no scheduler, that is what brings a late return in.

## Trying it

Sign in as Jordan Lee and deposit `120.00` at `/app/deposit`. It completes about
20 seconds later (`MOCK_SETTLE_SECONDS`). `120.13` comes back before it settles
and `120.14` after.
[All the magic amounts](../providers/rails.md#magic-amounts).

Scripts and the seed call `createDeposit` from `~server/transfers` inside
`withTx`. It does not ask whether the customer may deposit: that check is the
route's.
