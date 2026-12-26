# Broker

The broker places orders for shares and reports how they fill. The app
talks to it through `BrokerPort`, and the mock is the default
(`BROKER_PROVIDER=mock`).

- The port: `src/server/providers/broker/port.ts`
- The mock: `src/server/providers/broker/mock.ts`
- The magic quantities: `src/server/providers/broker/outcomes.ts`
- The flow that uses it: [docs/flows/orders.md](../flows/orders.md)

## The port

| Method        | What it does                                                  |
| ------------- | ------------------------------------------------------------- |
| `placeOrder`  | Hands an order to the broker and answers with its reference   |
| `getOrder`    | Where an order stands, with every fill so far                 |
| `findOrder`   | The order placed under a key, or null when there is none      |
| `cancelOrder` | Asks the broker to stop an order, and answers where it stands |

Quantities are share units (six decimals) and prices are at the price
scale (four decimals), as bigints. `now` is passed in by the caller, so
a test moves time by moving its clock.

An order carries a **worst price**: its limit, or for a market order
the quote moved against the customer by the buffer. The broker must not
fill past it. A buy sets aside what it would cost at that price, so no
fill can cost more than was set aside. A market order whose price has
left the buffer by the time the broker acts is rejected with
`PRICE_MOVED`.

`findOrder` is asked when an account was frozen and an earlier `placeOrder`
got no answer ([freezing an account](../flows/account-freeze.md)). A null gives
the customer's money back. So an adapter answers null only when it is sure
that a call on its way will place nothing either, and otherwise throws a
retryable error.

A fill has an id that is unique within its order and never changes.
The app keeps a fill once per id, so the broker may report it on every
poll.

A fill also says when it settles, `settlesAt`: when the broker pays for a
sale, or is paid for a buy. What a sale brought in cannot leave the
platform before that ([what may leave](../limits.md#money-from-a-sale-that-has-not-settled)).

## The mock

The mock keeps what it was handed in `mock_provider_records` and works
out where an order stands from that record, the clock and the simulated
prices of [market data](market-data.md). It keeps no fills: asked twice
at the same moment, it answers the same.

- The broker acts on an order `MOCK_SETTLE_SECONDS` after it was placed,
  20 by default. Until then the order is accepted and nothing else.
- A market order fills whole at that moment, at the simulated price of
  that moment.
- A limit order is matched from that moment on, five second bucket by
  bucket, and fills whole in the first bucket whose price is at its
  limit or better, at that price. A limit the walk can never reach
  stays open until its end.
- A fill settles on the next weekday at 14:00 UTC, which is the morning in
  New York. The day of the trade is the date in New York. The mock knows no
  holidays, so it can name a day on which no US broker pays.
- A limit order ends at its `expiresAt`, a day after it was placed.
- A cancel stops the order at the moment it reaches the mock. A fill
  that came first stands.
- A second `placeOrder` under the same key places nothing and answers
  with the first order.

### Magic quantities

The digits are of the quantity in share units, which have six
decimals: `130000` is a quantity that ends in .13, such as 1.13 shares.
This table is printed from `brokerOutcomes`, and a test keeps the two
the same.

| Amount ends in | Outcome    | What happens                                                                                                                                                            |
| -------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `130000`       | `rejected` | The broker takes the order and then rejects it. Nothing fills, and everything that was set aside comes back                                                             |
| `770000`       | `partial`  | The broker fills half of the order and leaves the rest open, until it is cancelled (by the product for a market order, after 15 minutes) or, for a limit order, expires |

Any other quantity takes the normal path.

## Settlement of cash

The order flow posts `trade.settled`
(see [the ledger](../ledger.md#trade-buy-and-sell-shares)) in the same
transaction as the fill, before the day the mock names
([why](../flows/orders.md#settlement-of-the-cash)). A real broker settles
later, in a batch, usually a day or more after the fill. A real adapter posts
`trade.settled` for each fill when the broker's settlement report
arrives, with the fill's id as the reference, and `plat:clearing` holds
the net owed in the meantime. It must not post it before the cash has
moved, because the bank's cash is what pays a withdrawal.

## A real adapter

Besides what every adapter owes (see
[ADR 0011](../adr/0011-mock-providers-by-default.md)), a broker adapter
must:

1. Send the worst price as a limit to the vendor, also for a market
   order, so that a fill never costs more than the app set aside.
2. Map the vendor's statuses to the six of `BROKER_ORDER_STATUSES`, and
   report every fill with a stable id.
3. Never report a rejection after a fill. The app refuses such an
   answer and leaves the event for a person to look at.
4. Say with each fill when it settles, from the vendor's own date and with
   its holidays.
