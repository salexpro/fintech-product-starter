# Orders: buying and selling shares

A customer buys and sells shares of the made-up instruments with the
dollars they hold. An order sets aside what it needs, is handed to the
broker in the background, and is open until the broker reports a fill.
Nothing shows an order as filled before a fill is posted to the ledger.

- Rules: `src/domain/orders` (states, groups, limits, the button) and
  `src/domain/market` (simulated prices)
- Server: `src/server/orders`
- Tables: `orders` and `order_fills` in `src/server/db/schema/orders.ts`
- Routes: `src/app/api/v1/instruments` and `src/app/api/v1/orders`
- Screens: `/app/trade`, `/app/trade/[symbol]` with the chart, the form,
  what the customer holds and their open orders, `/app/orders` and
  `/app/orders/[orderId]`, from `src/components/trade`
- Providers: [market data](../providers/market-data.md) and
  [the broker](../providers/broker.md)

## States

| State              | Meaning                                                          | Group    |
| ------------------ | ---------------------------------------------------------------- | -------- |
| `created`          | Accepted here. Its dollars or shares are locked                  | `open`   |
| `submitted`        | Handed to the broker, and waiting for it                         | `open`   |
| `partially_filled` | Part of it has filled. The rest is still at the broker           | `open`   |
| `filled`           | All of it has filled                                             | `done`   |
| `cancelled`        | Stopped by the customer, or at the end of a market order's time  | `closed` |
| `rejected`         | The broker refused it. Nothing filled                            | `closed` |
| `expired`          | A limit order reached the end of its day. A part may have filled | `closed` |

The moves are declared in `orderMachine`:

```
created          -> submitted, rejected
submitted        -> partially_filled, filled, cancelled, rejected, expired
partially_filled -> partially_filled, filled, cancelled, expired
```

A partly filled order is never rejected: a broker refuses an order
whole, before any of it fills. An order that was not sent yet is not
cancelled on the spot either: an earlier attempt to send it may have
reached the broker, and only the broker can say. The cancel waits its
turn behind the send (see below).

**Groups** (`orderGroupOf`) are what lists filter by: `open` is still
working, `done` went through in full, `closed` ended without filling all
of it. **Display states** (`orderDisplayState`) are what a customer
reads: `created` and `submitted` are both `open`, and an open order the
customer asked to cancel is `cancelling` until the broker answers,
because a fill can still come first.

## Size and price

The limits are constants in `src/domain/orders/limits.ts`. A limit that
depends on the customer or the day belongs in a risk engine, which this
starter does not have.

| Rule                   | Value                                        |
| ---------------------- | -------------------------------------------- |
| Smallest order         | 0.01 shares                                  |
| Largest order          | 1000 shares                                  |
| Limit price            | More than zero, at most $1,000,000 a share   |
| Market order buffer    | 2 percent of the quote, rounded away from it |
| Life of a limit order  | One day                                      |
| Life of a market order | 15 minutes                                   |
| Polling stops          | Two days after the order was placed          |

A request outside them is answered 422 with the field that is wrong.

A price that an order rests on is shown with every decimal of the price
scale, four, as `$128.4000` (`Price` in `src/components/trade`): in the
form, on the order and on its fills. A quote that refreshes then keeps
its width, and a limit price such as `$10.0001` is never shown rounded.
Where a price is only there to look at, on a chart, in the list of shares
and on the home page, it has two decimals, as dollar amounts have.

## What a buy and a sell set aside

An order locks the most it could spend.

- **A sell** locks its shares.
- **A limit buy** locks what it costs at its limit price.
- **A market buy** has no price yet when it is placed. It locks what it
  costs at its **worst price**, the quote plus the buffer, and the
  broker is told never to fill above it. What the fill does not use
  comes back when the order ends. A market sell has a worst price too,
  the quote minus the buffer.

Each fill moves the filled part between the customer and the broker
accounts, and the order's end releases the rest. Whatever happens, the
locked amount of the order is zero once it is final. The journals are
the trade templates of [the ledger](../ledger.md#trade-buy-and-sell-shares):

| When                | Journal                                                         | Reference |
| ------------------- | --------------------------------------------------------------- | --------- |
| The order is placed | `trade.buy.locked` or `trade.sell.locked`                       | The order |
| A fill is reported  | `trade.buy.filled` or `trade.sell.filled`                       | The fill  |
| The fill's cash     | `trade.settled`, for a fill worth at least a cent               | The fill  |
| The order ends      | `trade.buy.released` or `trade.sell.released`, for what is left | The order |

### Settlement of the cash

A fill books its dollars against `plat:clearing`: what the broker and
the platform owe each other. The cash itself moves later, when the
broker settles, and then `trade.settled` moves it between
`plat:clearing` and `plat:bank`. A buy pays the broker out of the bank.
A sell brings the broker's payment into the bank. Without it, a gain
from selling would sit in clearing and the bank would hold less than
the customers are owed, so a withdrawal of the gain could not be paid.

The order flow posts `trade.settled` in the same transaction as the fill,
as if the broker paid at once. A fill that moves no cents posts nothing. A
real broker settles later, in a batch. A real adapter posts
`trade.settled` when the broker's settlement report arrives, and until
then `plat:clearing` holds the net owed.

**What a customer may do goes by the real day.** The broker says with each
fill when it settles, and `order_fills` keeps it as `settles_at`. What a
sale brought in buys other shares at once and does not leave before
([money from a sale](../limits.md#money-from-a-sale-that-has-not-settled)).
So with the mock, `plat:bank` has the cash of a sale before a broker would
have paid it, and the customer cannot take it out in that time.

The journal could wait for the day as well. That takes a sweeper that
posts it and makes up for its lost runs, and the bank movements of
[reconciliation](../reconciliation.md), the statements of the mock bank and
the demo's written past would all have to follow it. With a real broker the
report does that work, so it is not built here.

### The cents of a fill

The rounding rule is applied to the order, not to each fill: a buy
rounds up and a sell rounds down, once. A broker can split an order
into many fills, each at its own price, and rounding each one would
round many times. A buy filled in n parts could then cost up to n - 1
cents more than its lock, and the ledger would refuse the last fill.

So a fill's cents are worked out from the running total
(`fillAmountFor` in `src/domain/orders/fills.ts`):

1. Add up the exact value of every fill of the order so far, this one
   included: quantity times price, with nothing dropped. The parts
   come from `order_fills`.
2. Round that total once: up for a buy, down for a sell.
3. The fill moves that, less what the earlier fills moved.

The fills of an order then add up to its total rounded once, whatever
the parts. A buy never costs more than its lock: every fill is at its
worst price or better, so the total is at most the quantity at the
worst price, which is what the lock rounded up. A sell is paid its
total less under a cent.

A fill can move no cents: a part of a buy that an earlier round-up
already paid for, or a sell worth less than a cent. Its journal then
moves the shares and leaves out the dollar legs, and its row in
`order_fills` has an amount of zero.

## The flow

```
POST /api/v1/orders
  requireCapability(trade)
  quote from market data, worst price, amount to lock
  insert the order                   created
  transition, audit row
  outbox: order.created
  post the lock                      trade.buy.locked or trade.sell.locked
  kickBackgroundWork()
  201 with the order, created

order.created handler                (outbox, under the order's lock)
  broker.placeOrder, key = order-submit:<orderId>
  submitted, next_attempt_at set     or rejected and released, on a final refusal

orders.poll sweeper                  (each run of background work)
  due orders, FOR UPDATE SKIP LOCKED
  attempt + 1, next_attempt_at pushed forward
  outbox: order.poll, key attempt:<n>
    or, once, for a market order past its 15 minutes:
  outbox: order.time_ended, key time_ended
  counts as stuck: orders two days old, and orders past their end
    behind a dead event

order.poll handler                   (outbox, under the order's lock)
  broker.getOrder
  each new fill: order_fills row
  post the journals of the new fills, and the release at the end, at once
  partially_filled, or the final state

POST /api/v1/orders/{orderId}/cancel
  cancel_requested_at set, audit row
  outbox: order.cancel_requested
  202 with the order, cancelling

order.cancel_requested handler
  broker.cancelOrder, key = order-cancel:<orderId>
  the same as a poll: a fill that came first stands

order.time_ended handler
  broker.cancelOrder, key = order-cancel:<orderId>
  the same as a cancel, with the reason MARKET_TIME_ENDED

order.account_paused handler         (appended when staff freeze the account)
  broker.cancelOrder, key = order-cancel:<orderId>
  the same as a cancel, with the reason ACCOUNT_PAUSED
```

- Every handler locks the order row `FOR UPDATE` and returns quietly
  when the order has already moved past its step, because an event can
  be delivered again.
- A fill of a sale takes the customer's row as well, after the order's
  (`lockCustomerMoney`). A withdrawal that is asked for at that moment then
  sees the dollars together with the day they settle, or neither.
- The broker's idempotency key names the order and the step, never the
  event (`providerKey` in `src/server/providers/key.ts`):
  `order-submit:<orderId>` to place it and `order-cancel:<orderId>` to
  cancel it, whether the customer asked or its time ended. A run that
  called the broker and crashed, a retry, or a requeue under a new
  event reaches the same outside order, so nothing is placed or
  cancelled twice.
- The events of one order run one at a time and in order, so a cancel
  reaches the broker after the order did.
- A broker failure marked retryable is thrown, and the outbox retries
  with a growing wait. A final refusal of the first call rejects the
  order with the provider's code as the reason and releases everything.
  After that the broker holds the order and may fill it, so this side
  never drops it on its own: a poll or a cancel that keeps failing ends
  up dead, where a person sees it.
- A reason from the broker is stored only as one of the order's own
  codes (`orderReasonFromProvider`). The port asks for a code, but a
  real broker can send free text such as `R-17 price limit`, which the
  CHECK on the reason columns would refuse, freezing the order. Anything
  that is not one of ours is stored under the fallback, such as
  `BROKER_REJECTED`, with the broker's words in the transition's detail
  as `providerReason`.
- Every order has an end, and the sweeper keeps it, so it holds while
  a handler cannot run. A limit order expires at the broker after its
  day. A market order still open 15 minutes after it was placed
  (`MARKET_ORDER_LIFETIME_MS`), because the broker filled only part of
  it, gets one `order.time_ended` event: its handler asks the broker to
  cancel the rest, a fill that came first stands, and the rest of the
  lock comes back. The order ends `cancelled` with the reason
  `MARKET_TIME_ENDED`.
- An order of an account that is frozen, or was since the customer placed
  it, does not go to the broker. It ends `rejected` with the reason
  `ACCOUNT_PAUSED`, and the whole lock comes back. When an earlier try got no
  answer, the broker is asked whether it has the order (`findOrder`), and one
  it has is cancelled. So is every order it holds
  ([freezing an account](account-freeze.md)).
- Polling stops two days after an order was placed
  (`ORDER_POLLING_MAX_AGE_MS`), a day past the end of the longest
  order. An order still open then is left for a person: the sweeper
  counts it under `stuck` on every run, as it does an order past its
  end that a dead event holds back. See
  [the runbook](../runbooks/stuck-background-work.md).
- Waiting on the broker is polling. Polls come after 2, 2, 3, 5, 8, 12,
  20, 30 and 45 seconds, and then once a minute (`orderPollDelayMs`),
  one at a time: an order with an unfinished event gets no new poll.
- Which orders are due is decided with the app's clock, the one the
  time to ask again was worked out from and the one the broker is asked
  with. The tests move that clock.
- The read route calls `kickBackgroundWork()` while the order is open,
  so an order someone watches keeps moving. The screen asks again every
  2 seconds for the first minute after the order's last step, then
  every 30 seconds, then every 60 (`pollInterval`), stops once it is
  final or after a 4xx, and then loads the balances and the total again.
  A refresh that fails keeps the order on screen with a short notice.

## Idempotency

The four layers of [ADR 0005](../adr/0005-four-layer-idempotency.md):

1. The order form sends each request under the key of its content, and
   `useSubmitGuard` sends once for two clicks in one frame. The convert
   form and the cancel button do the same.
2. `placeOrder` is `idempotent` with `resource: 'order'`. A replay after
   the order was cancelled, rejected or expired with nothing filled
   answers 409 `IDEMPOTENCY_RESOURCE_CLOSED`, never the old 201. An
   order that filled in part before it ended replays its 201: "start
   again with a new key" would invite a second buy of the part that
   went through, so the answer names the order instead.
3. `orders` keeps the key, unique per customer, and the order's id is
   made from the two.
4. Every journal is posted once by its kind and reference. A fill is
   kept once per order and broker fill id, and its id is made from the
   two.

## API

| Method | Path                                 | Operation         | Needs            |
| ------ | ------------------------------------ | ----------------- | ---------------- |
| GET    | `/api/v1/instruments`                | `listInstruments` | A session        |
| GET    | `/api/v1/instruments/{symbol}/quote` | `getQuote`        | A session        |
| POST   | `/api/v1/orders`                     | `placeOrder`      | Capability trade |
| GET    | `/api/v1/orders`                     | `listOrders`      | A customer       |
| GET    | `/api/v1/orders/{orderId}`           | `getOrder`        | A customer       |
| POST   | `/api/v1/orders/{orderId}/cancel`    | `cancelOrder`     | A customer       |

A cancel asks only for a customer record: stopping an order moves no
money out, so a restricted account may still do it.

| Code                        | Status | When                                         |
| --------------------------- | ------ | -------------------------------------------- |
| `ORDER_INSUFFICIENT_FUNDS`  | 409    | A buy needs more dollars than are available  |
| `ORDER_INSUFFICIENT_SHARES` | 409    | A sell is for more shares than are available |
| `ORDER_NOT_OPEN`            | 409    | A cancel of an order that has ended          |
| `PRICE_UNAVAILABLE`         | 503    | Market data gave no price. Try again shortly |

Outbox events: `order.created`, `order.poll`, `order.cancel_requested`,
`order.time_ended`, `order.account_paused`.
Sweeper: `orders.poll`. Audit actions, one for every move a customer
can see or that moves money: `orders.order.placed`,
`orders.order.submitted`, `orders.order.partially_filled`,
`orders.order.cancel_requested`, `orders.order.filled`,
`orders.order.cancelled`, `orders.order.rejected`,
`orders.order.expired`.

## In the ops console

Staff read orders at `/ops/orders` with `ops:orders:read`. The Stuck
view lists the orders the sweeper counts under `stuck`, by the same
condition (`stuckOrders`), and each order's page shows its fills,
journals, outbox events and audit trail
([docs/ops.md](../ops.md#orders)).

An admin ends a stuck order with **Cancel at the broker**:
`POST /api/ops/v1/orders/{orderId}/cancel-at-broker`, operation
`cancelOrderAtBroker`, with `ops:orders:resolve` and a fresh code for
`ops:order:resolve`. It is open only once the sweeper has stopped
asking: two days after the order was placed, or once a dead event
holds it back. It sends the broker the
same cancel as every other, under `order-cancel:<orderId>`, through
`cancelAtBroker`, and takes in the answer as a handler does. A fill
that came first stands. When the customer had asked to cancel, the
reason is theirs, `CANCELLED_BY_CUSTOMER`. Otherwise the order ends
`cancelled` with no reason, so the customer reads that it was cancelled
and what was not filled is free again, and nothing about ops. The
action's audit row is `orders.order.broker_cancel_sent`, at high
severity, with the person and their note.

## Placing an order from server code

The demo seed, a script or a test places an order the way the route
does, in a transaction of its own:

```ts
import { withTx } from '~server/db/client'
import { OrderRefusedError, placeOrder } from '~server/orders'

const order = await withTx(db, (tx) =>
  placeOrder(tx, {
    customerId: customer.id,
    symbol: 'ACME',
    side: 'buy',
    type: 'market',
    quantity: 2_000_000n, // 2 shares
    limitPrice: null,
    now: new Date(),
    actor: { type: 'system' },
    trigger: 'manual',
  })
)
// Then run background work, or let the next kick or tick move it along
```

It throws `OrderRefusedError` with a `code` for missing dollars or
shares or a missing price, and leaves nothing behind when it does.

## The button

The button that places an order has one state at a time, worked out by
`orderButtonState` from every fact that can stop the order: whether the
account may trade, whether the price and the balance have loaded or
failed to, the quantity, the limit price and its highest value, the
size limits, what the order sets aside against what is free, and a
request in flight. A load that failed is not a wait: the button says
so and offers to load it again. `orderButtonView` gives
each state its label, whether it can be pressed and the sentence under
it, so they cannot disagree. A test walks every combination.

## Trying it

As Jordan Lee, give yourself dollars with `pnpm persona:fund jordan
1000`, open `/app/trade` and pick a share. A market buy shows as open
for about 20 seconds, the delay of the mock broker, and then as filled.
Use a quantity that ends in .13 to see a rejection, or .77 to see a
partial fill that you can then cancel. A market order left partly
filled is cancelled for you 15 minutes after it was placed.
