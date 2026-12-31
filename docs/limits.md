# What may leave

Having the money is not enough to send it. Three rules sit on top of the balance:
velocity limits, a hold on fresh deposits, and a hold on share sales the broker has not
paid for. The reasoning is in [ADR 0025](adr/0025-what-may-leave.md).

The rules are pure functions in `src/domain/limits`. `src/server/limits` reads the facts
and refuses. The minimum and maximum of a single transfer are a separate rule, in
`src/domain/transfers/limits.ts`.

## Limits over time

Every customer has a level.

| Level    | Leaves in 24 hours | Leaves in 30 days | Comes in in 24 hours | Comes in in 30 days |
| -------- | ------------------ | ----------------- | -------------------- | ------------------- |
| New      | $2,000             | $10,000           | $5,000               | $20,000             |
| Standard | $10,000            | $50,000           | $25,000              | $100,000            |
| Raised   | $50,000            | $250,000          | $100,000             | $500,000            |

**The numbers are examples.** Set your own in `LEVEL_LIMITS`. A test compares this table
with the code.

- New lasts for 30 days after verification and turns into Standard by date, with no job to
  run. Raised comes only from staff. A level staff set stays until staff change it.
- Bank payouts and sends on chain share one sum. One ACUSD is one dollar.
- The windows roll. No calendar days, so no midnight reset to wait for and no time zones.
- Everything asked for counts unless it failed, was rejected or came back. Pending
  transfers count too, or ten could go in at once.

Trades and conversions have no limits. That money stays on the platform.

## Money the bank can still take back

Banks return deposits days or weeks later
([the return window](flows/deposit.md#the-return-window)). If the money has left by then,
you have lost it. So deposits from the last `DEPOSIT_HOLD_DAYS` days, 5 by default, can be
traded and converted but cannot leave. `0` turns the hold off.

What may leave is available dollars plus ACUSD, minus those deposits. Shares do not count
as cover: their price moves, and the ledger takes a return from dollars.

This covers most returns, not all:

- The hold is shorter than the time a bank has. A longer one annoys more customers, a
  shorter one costs more in returns. It is a risk decision, so it is a setting.
- A return is booked at once only if the dollars are there. If the customer converted them
  or bought shares, the transfer parks with `LATE_RETURN_UNCOVERED`, staff settle it, and
  the whole deposit stays held until they do.

## Money from a sale that has not settled

In the US a broker pays for shares by the next business day
([SEC](https://www.sec.gov/newsroom/press-releases/2023-29)). Until then the proceeds can
buy other shares or be converted, but cannot leave. The broker gives the date with each
fill, and `order_fills` keeps it.

ACUSD does not make up for these dollars, as it does for a deposit: a bank pays out
dollars, and these have not arrived. Converting them first does not get them out either.

The ledger books the cash with the fill, a day or more before a real broker pays it
([why](flows/orders.md#settlement-of-the-cash)).

Two leftovers:

- **Free riding is not checked.** Shares bought with unsettled proceeds can be sold again
  before the first sale settles. In the US that can restrict a cash account for 90 days
  ([12 CFR 220.8(c)](https://www.govinfo.gov/content/pkg/CFR-2025-title12-vol3/pdf/CFR-2025-title12-vol3-sec220-8.pdf)).
- With TigerBeetle, a run that died after a fill can leave the sale's dollars unheld until
  the next poll of the order.

## When there is no room

Withdrawals and deposits over a limit get 409 with the reason and what would work:

```json
{
  "code": "LIMIT_REACHED",
  "detail": "Your limit is $2,000.00 in 24 hours. You can send $1,759.83 now. $150.00 more from December 24, 19:22 UTC.",
  "room": {
    "now": "1759.83",
    "stop": "LIMIT_24_HOURS",
    "next": { "at": "2026-12-24T19:21:03.858Z", "more": "150.00" }
  }
}
```

| Code                  | Why                                                                                      |
| --------------------- | ---------------------------------------------------------------------------------------- |
| `INSUFFICIENT_FUNDS`  | Not enough money. Checked before the rest                                                |
| `LIMIT_REACHED`       | A velocity limit                                                                         |
| `DEPOSIT_NOT_CLEARED` | The bank can still take the rest back                                                    |
| `SALE_NOT_SETTLED`    | The broker has not paid the rest yet                                                     |
| `RECOVERY_HOLD`       | The account was recovered in the last day ([recovery](auth/recovery.md)). Nothing leaves |

`next` is null when waiting alone does not help. A refusal writes nothing and burns neither
the step-up code nor the idempotency key, so the same request works once there is room.

`GET /api/v1/me/limits` gives the same numbers for the screens. It is a hint. The write
decides.

## Two requests at the same moment

The sums are read inside the transaction that writes the transfer, after it has locked the
customer's row (`lockCustomerMoney`). The second request waits and then sees the first.
Deposits that settle or return and sales that fill take the same row. A test sends twenty
withdrawals at once with room for three. Three pass.

If you add anything that lets money out, take that lock first, in
[this order](ledger.md#the-order-of-locks).

## Changing a level

An admin does it on the customer's page, with a reason and a fresh code. "The customer
asked" is a reason to lower a limit and never one to raise it, since a thief asks too.
Raised takes a second approver when `SECOND_APPROVAL_FROM` is set, whatever the amount.
Lowering a level cancels nothing already requested. It only leaves less room.

## What it leaves out

Limits per address or bank account, limits on trading, holds that depend on the customer
or the amount, automatic raises, and a lower limit customers set for themselves.
