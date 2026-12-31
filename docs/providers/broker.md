# Broker

Places [share orders](../flows/orders.md) and reports their fills.

## The port

`src/server/providers/broker/port.ts`: place, find, ask and cancel an order.

- **A worst price goes with every order**, market orders too. The app has set aside
  what a buy costs at that price, and a fill beyond it would cost more than
  that.
- **Each fill says when it settles.** What a sale brought in cannot leave the platform
  before that ([limits](../limits.md#money-from-a-sale-that-has-not-settled)).

## The mock

An order is accepted, and acted on after `MOCK_SETTLE_SECONDS`. A market order fills
at the [simulated price](market-data.md), a limit order once the price reaches it, or
it expires after a day. Fills settle on the next weekday. The mock knows no holidays.

### Magic quantities

Quantities have six decimals, so `130000` is one such as 1.13 shares.

| Amount ends in | Outcome    | What happens                                                                                                                                                            |
| -------------- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `130000`       | `rejected` | The broker takes the order and then rejects it. Nothing fills, and everything that was set aside comes back                                                             |
| `770000`       | `partial`  | The broker fills half of the order and leaves the rest open, until it is cancelled (by the product for a market order, after 15 minutes) or, for a limit order, expires |

## A real adapter

- Send the worst price as a limit, also for a market order.
- Give each fill an id that never changes. The app books a fill once per id.
- Never report `rejected` after a fill. The app refuses it, and staff have to look.
- Take the settlement date from the vendor, holidays included.
- **`findOrder` answering null gives the customer's money back**, as with
  [the issuer](issuer.md#a-real-adapter). When unsure, throw a retryable error.
- **Move the cash when the broker does.** Today the app posts `trade.settled` together
  with the fill. With a real broker, post it when the settlement report arrives.
  Earlier, and the ledger shows cash at the bank that cannot pay a withdrawal yet
  ([settlement of the cash](../flows/orders.md#settlement-of-the-cash)).
