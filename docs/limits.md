# What may leave

Three rules decide how much a customer may send out now, besides what they
have. Limits over time keep one customer, or whoever took over their
account, from moving a great deal in many small parts. The hold on new
deposits keeps money from leaving that the bank can still take back. And
what a sale of shares brought in stays until the broker has paid it.

- Rules, with no clock and no database: `src/domain/limits`
- Reading the facts and refusing: `src/server/limits`
- Routes: `GET /api/v1/me/limits` for the customer,
  `GET /api/ops/v1/customers/{customerId}/limits` and
  `POST /api/ops/v1/customers/{customerId}/level` for staff
- Screens: the card and the line under the amount in
  `src/components/limits`, the card for staff in
  `src/components/ops/customers`
- The decision: [ADR 0025](adr/0025-what-may-leave.md)

The smallest and the largest amount of one transfer are another rule, the
same for everybody (`src/domain/transfers/limits.ts`).

## Limits over time

Every customer is on a level. Each level has a limit for 24 hours and one
for 30 days, for what leaves and for what comes in from a bank.

| Level    | Leaves in 24 hours | Leaves in 30 days | Comes in in 24 hours | Comes in in 30 days |
| -------- | ------------------ | ----------------- | -------------------- | ------------------- |
| New      | $2,000             | $10,000           | $5,000               | $20,000             |
| Standard | $10,000            | $50,000           | $25,000              | $100,000            |
| Raised   | $50,000            | $250,000          | $100,000             | $500,000            |

The numbers are an example, not advice. They are in `LEVEL_LIMITS`, and a
test compares them with this table.

- **New** is the first 30 days after the customer's checks passed. After
  that a customer is **Standard**, with nothing to run: the level is worked
  out from the date.
- **Raised** is given by staff, never by time. Staff can also put a customer
  back on New or Standard. A level that staff set stays until staff change
  it.
- What leaves is one sum, to a bank and on chain together. One ACUSD counts
  as one dollar, to the millionth.
- The windows roll. A transfer counts until the millisecond it is 24 hours,
  or 30 days, old. They are hours and not days of a calendar, so no time
  zone and no change of the clocks makes one longer.

**What counts** is every transfer of that direction that was asked for in
the window and has not failed, been rejected or come back. One that still
waits counts, or ten could be asked for at once. One that fails gives its
part back at that moment.

Conversions and orders do not ask the limits. The money stays on the
platform.

## Money the bank can still take back

A bank can take a deposit back days or weeks after it arrived
([the return window](flows/deposit.md#the-return-window)). If the money has
left by then, it is gone twice.

So what came from a bank in the last `DEPOSIT_HOLD_DAYS` days, 5 unless you
set it, can be traded and converted and cannot leave. It counts from the
moment it arrived. `0` turns the rule off.

What may leave is the customer's available dollars and ACUSD together, less
those deposits, and never below zero. Either asset covers a deposit, since
ACUSD turns back into dollars one for one on the platform.

**Shares do not count as cover**, also when the deposit bought them. Their
price moves, they can be sold only while somebody buys, and the ledger takes
a return from the dollars. A share is worth nothing to it on that day.

A return that comes within the hold then finds the value still on the
platform, unless the customer bought shares with it. As dollars it is booked
at once. As ACUSD it is not, since the ledger takes a return from the
dollars: the transfer is parked (`LATE_RETURN_UNCOVERED`) and a person
settles it. The same happens to a return that finds the money gone. Until
then the whole deposit is held, with no date.

The hold is shorter than the window a bank has. A longer one keeps more
customers from their own money, and a shorter one loses more to returns. That
is a choice about risk, so it is a setting.

The public demo holds back dollars alone, here and below, since its visitors
share one customer ([why](demo.md#limits-over-time)).

## Money from a sale that has not settled

A broker pays for shares after the trade and not with it. In the US that has
been the first business day after the trade at the latest since
[28 May 2024](https://www.sec.gov/newsroom/press-releases/2023-29), unless
both sides agreed on another day
([17 CFR 240.15c6-1](https://www.govinfo.gov/content/pkg/CFR-2025-title17-vol4/pdf/CFR-2025-title17-vol4-sec240-15c6-1.pdf)).
Until then the platform does not have the money.

So what a sale brought in can buy other shares and be converted at once, and
cannot leave before it settles. The broker says when that is with each fill
([the port](providers/broker.md#the-port)), and `order_fills` keeps it.

- **In dollars** may leave what is available, less those sales. ACUSD does
  not stand in for them, as it does for a deposit: a bank pays out dollars,
  and these have not come.
- **In ACUSD** it is the two assets together, less the same sales and the
  deposits above. So the money does not leave by way of a conversion either.
- **Buying other shares with it changes nothing about the sale.** It is held
  in full until its day, and what is available has become less.

Under the amount stands "$300.00 more from December 28, when the broker has
paid for shares you sold." The cash itself is booked with the fill, a day or more before a
real broker pays it. [Settlement of the cash](flows/orders.md#settlement-of-the-cash)
says why.

With the ledger in TigerBeetle, a run that was lost can leave the dollars of a
sale there before its fill is recorded here. They are not held until the step
has run again, which is at the next poll of the order.

## After a recovery

For a day after somebody got back into the account, nothing leaves it
(`RECOVERY_HOLD_HOURS`). Money can come in, and be traded and converted.
[Getting back into an account](auth/recovery.md) has the reason, and every step
that starts that day.

## When there is no room

A withdrawal, a send on chain and a deposit are refused with 409. The answer
has the reason in words and the same as data:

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

- `LIMIT_REACHED`: a limit over time. `DEPOSIT_NOT_CLEARED`: the bank can
  still take the rest back. `SALE_NOT_SETTLED`: the broker has not paid the
  rest yet. `RECOVERY_HOLD`: somebody got back into the account a short while
  ago. `INSUFFICIENT_FUNDS` comes before all of them, for more than the
  customer has.
- `now` is what may leave instead, and `stop` is the rule that keeps it from
  being more.
- `next` is the first moment at which more may leave if nothing else
  happens, and how much more. It is null when time alone brings none.

Nothing is written, the code the person entered is not spent, and the
idempotency key is free: the same request goes through once there is room.

`GET /api/v1/me/limits` answers the same for every asset, with how far each
limit is used. The screens use it to say so before anything is sent. It is a
hint. The write works it out again.

## Two requests at the same moment

Two withdrawals must not both see the room there is for one. The sums are
read in the transaction that writes the transfer, after it has taken the
customer's row for itself (`lockCustomerMoney`). The next one waits, and
reads what the first one wrote. A deposit that settles or is returned takes
the same row, and so does a sale that fills. So a withdrawal never sees a
deposit or a sale without its money or the other way round.
[The order of locks](ledger.md#the-order-of-locks) says where the row comes.

A test asks for twenty withdrawals at once with room for three. Three pass.

A request that comes again under its key is not in its own way. If its
transfer is there, the answer is that the key was used, and not that there
is no room. With the ledger in TigerBeetle, a run that was lost can have left
its lock there, so the money is missing and it is the request's own. The
ledger is asked for that before anything is refused, and the request takes
its lock over.

The transfers are read with one query and the sales with another, and each
part of them has an index. Only the last 30 days are read, and the deposits
the bank can still take back.
So a customer of many years costs no more than a new one who moves as much.

## Changing a level

An admin can put a customer on another level, with a reason from a list and
a fresh code for that change alone. That the customer asked for it is a
reason to let less through and never one to let more: a thief asks for that
too.

While `SECOND_APPROVAL_FROM` is set, Raised takes a second person
([a second person's approval](flows/second-approval.md)). No amount says how
much it lets through, so it always does. The change counts from the next
deposit or withdrawal on, and is an audit row at high severity,
`customers.customer.level_changed`. Nobody can change their own.

## What it leaves out

- Limits for trading and for conversions, and limits per address or per bank
  account.
- A hold that looks at the customer or at the amount. It is the same for
  everybody.
- Free riding. Shares that were bought with the money of a sale can be sold
  again before that sale has settled. In the US, selling shares that were not
  paid for in full can cost a cash account the right to pay after the trade
  for 90 days
  ([12 CFR 220.8(c)](https://www.govinfo.gov/content/pkg/CFR-2025-title12-vol3/pdf/CFR-2025-title12-vol3-sec220-8.pdf)).
- Raising a level by itself, from how somebody behaves.
- The customer setting a lower limit of their own.
