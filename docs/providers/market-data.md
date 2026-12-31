# Market data

Prices of shares, now and in the past. The interface is
`src/server/providers/marketData/port.ts`. It is read inside a request, since an order
cannot be sized without a price. When there is none, the route answers 503
`PRICE_UNAVAILABLE` and nothing is written.

**A price in a chart and a quote for the same moment have to be the same price.** The
end of a chart stands next to the current price, and a customer compares them. What
somebody had in the past is worked out from these prices too
([charts](../ledger.md#what-a-chart-is-read-from)). If one share has no price for a
moment, there is no chart, rather than one with a part missing.

## The mock

It stores nothing. A price is a function of the symbol and the time
(`src/domain/market/walk.ts`), so every instance and every test gets the same one, at
any moment. It stays within about 20 percent of its anchor. There is no spread, and
the market never closes, which the page of a share says.

## A real adapter

- A closed market has no price. Give the last one before the moment, never the next
  one: nobody knew it yet.
- **Watch splits.** Vendors correct old prices for a split. The ledger still has the
  number of shares from before it, so the past comes out wrong.
- History and quotes often come from two feeds that disagree. The last point of a
  chart is a quote, so a gap shows right there.
