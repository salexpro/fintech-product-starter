# Orders: buying and selling shares

An order locks what it needs, goes to the broker in the background, and is open
until the broker reports a fill. Nothing shows as filled before the fill is
posted to the ledger.

Rules are in `src/domain/orders`, the server side in `src/server/orders`. The
vendors are [the broker](../providers/broker.md) and
[market data](../providers/market-data.md).

## States

| State              | Meaning                                                          | Group    |
| ------------------ | ---------------------------------------------------------------- | -------- |
| `created`          | Accepted here. Its dollars or shares are locked                  | `open`   |
| `submitted`        | At the broker                                                    | `open`   |
| `partially_filled` | Part of it has filled, the rest is still at the broker           | `open`   |
| `filled`           | All of it has filled                                             | `done`   |
| `cancelled`        | Stopped by the customer, or at the end of a market order's time  | `closed` |
| `rejected`         | The broker refused it whole                                      | `closed` |
| `expired`          | A limit order reached the end of its day. A part may have filled | `closed` |

An order that was not sent yet is not cancelled on the spot. An earlier try may
have reached the broker, and only the broker can say, so the cancel waits its
turn behind the send. The customer reads `cancelling` until then, since a fill
can still come first.

## Size and price

Orders are 0.01 to 1000 shares, with a limit price of up to $1,000,000. The
limits are constants in `src/domain/orders/limits.ts`. Limits that depend on the
customer or the day belong in a risk engine, which this starter does not have.

**A market buy has no price yet, so it locks its worst price:** the quote plus 2
percent. The broker is told never to fill above it, and what the fill does not
use comes back. A limit buy locks its cost at the limit price, and a sell locks
its shares.

## The ledger

An order posts its lock, a journal for each fill and one for that fill's cash,
and at the end a release of what is left
([the journals](../ledger.md#trade-buy-and-sell-shares)). Whatever happens, the
locked amount is zero once the order is final.

### Settlement of the cash

A fill books its dollars against `plat:clearing`, which is what the broker and
the platform owe each other. `trade.settled` then moves the cash between
clearing and `plat:bank`. Without it a gain would sit in clearing, the bank
would hold less than customers are owed, and a withdrawal of the gain could not
be paid.

This starter posts `trade.settled` in the transaction of the fill, as if the
broker paid at once. A real broker pays later, in a batch. Its adapter posts
`trade.settled` when the settlement report arrives, and until then
`plat:clearing` holds the net owed.

**What a customer may take out goes by the real day.** The broker says with each
fill when it settles (`order_fills.settles_at`). Money from a sale buys other
shares at once and cannot leave before that day
([limits](../limits.md#money-from-a-sale-that-has-not-settled)).

### The cents of a fill

A broker can split an order into many fills, each at its own price. Rounding
each one would make a buy in n parts cost up to n - 1 cents more than its lock,
and the ledger would refuse the last fill.

So the running total of the order is rounded once, up for a buy and down for a
sell, and a fill moves that total less what earlier fills moved
(`fillAmountFor`). A buy never costs more than its lock. A fill can then move no
cents at all, and its journal has only the share legs.

## The flow

1. **The request** inserts the order and its event, and posts the lock last. It
   answers 201 with an order that is `created`.
2. **`order.created`** calls the broker under `order-submit:<orderId>`. A final
   refusal of the first call rejects the order and releases the lock.
3. **The `orders.poll` sweeper** queues `order.poll`, after 2 seconds at first
   and once a minute later. Each new fill is a row, and all journals of a poll
   are posted at once.
4. **A cancel** goes to the broker under `order-cancel:<orderId>`, whether the
   customer asked (`order.cancel_requested`), the time ran out
   (`order.time_ended`) or staff froze the account (`order.account_paused`). A
   fill that came first stands.

What matters when it goes wrong:

- **Once the broker has the order, this side never drops it.** A poll or a
  cancel that keeps failing ends up dead, where on-call sees it.
- **Every order has an end, and the sweeper keeps it.** A limit order expires
  after a day. A market order still open after 15 minutes is cancelled with
  `MARKET_TIME_ENDED`. Polling stops two days after the order was placed, and an
  order still open then counts as `stuck`
  ([the runbook](../runbooks/stuck-background-work.md)).
- **A broker's free text never reaches a reason column.** The CHECK there would
  refuse `R-17 price limit` and freeze the order. An unknown reason is stored as
  `BROKER_REJECTED`, with the broker's words in the move's detail.
- **An order of a frozen account does not go out.** It ends `rejected` with
  `ACCOUNT_PAUSED`. If an earlier try got no answer, the broker is asked whether
  it has the order (`findOrder`) ([freezing an account](account-freeze.md)).
- **An order that filled in part replays its 201,** also after it was cancelled.
  "Start again with a new key" would invite a second buy of the part that went
  through. One that ended with nothing filled answers 409
  `IDEMPOTENCY_RESOURCE_CLOSED`.

A restricted account may still cancel an order.

## A stuck order

`/ops/orders` has a view of what the sweeper counts as `stuck`. An admin ends
one with **Cancel at the broker**, behind a fresh code. It opens once the app
has stopped asking by itself: two days after the order was placed, or when a
dead event holds it back. It is the same cancel under the same key, so a fill
that came first stands. The customer reads that the order was cancelled and
nothing about ops ([the console](../ops.md)).

## Trying it

`pnpm persona:fund jordan 1000`, then buy a share at `/app/trade` as Jordan Lee.
It fills after about 20 seconds. A quantity that ends in .13 is rejected, and
.77 fills in part, which you can then cancel.

From server code, call `placeOrder` from `~server/orders` inside `withTx`. It
throws `OrderRefusedError` when dollars, shares or a price are missing, and
leaves nothing behind.
