# Market data

Market data says what an instrument costs, and what it cost before. The
app asks it through `MarketDataPort`, and the mock is the default
(`MARKET_DATA_PROVIDER=mock`).

- The port: `src/server/providers/marketData/port.ts`
- The mock: `src/server/providers/marketData/mock.ts`
- The simulated prices: `src/domain/market/walk.ts`
- The moments of a chart: `src/domain/market/history.ts`

## The port

| Method      | What it does                                            |
| ----------- | ------------------------------------------------------- |
| `quoteOf`   | The price of one instrument at a moment                 |
| `quotesOf`  | The prices of several, in the order asked for           |
| `historyOf` | What one instrument cost at each of a number of moments |

A quote is the price of one whole share at the instrument's price
scale, the moment it is for and when to ask again. There is one price:
the demo has no spread between buying and selling.

A history is asked for with a beginning, an end and a number of points,
and has a price for each of the moments spread evenly between the two,
oldest first. **A price in it and a quote for the same moment are the
same price.** Everything a customer compares rests on that: the end of a
chart and the price beside it, a fill and the line it was made on, what
their shares were worth last week and what the price was then.

Unlike the other ports, this one is called from a route. A price is a
read with no side effect, and an order cannot be sized without one. A
provider that cannot answer throws `ProviderError`, and the route
answers 503 `PRICE_UNAVAILABLE` with a time to try again.

## What a chart is drawn from

`GET /api/v1/instruments/{symbol}/history` has the prices over a day, a
week, 30 days or 90 days. `chartMoments` picks the moments, for this chart
and for the one of a customer's total, so the two never mean something
else by "the past day":

- They fall on whole steps of the clock: every ten minutes for a day,
  every hour for a week, every four hours for 30 days and every twelve for 90. So the past keeps its shape from one call to the next.
- They begin a full range ago, or a little earlier.
- The last point is not one of them. It is the quote of now, so the line
  ends at the price that stands beside it.

What a customer had in all is worked out from the entries of the ledger and
these prices: [the ledger](../ledger.md#what-a-chart-is-read-from). When a
share they held has no price for a moment, there is no chart, and not one
with a part missing.

## The mock: a walk with no state

The mock keeps nothing. A price is a pure function of the symbol and a
time bucket of five seconds, so the same symbol at the same moment has
the same price on any machine, in any process. A test can work out
tomorrow's price, and two instances of the app never disagree.

How a price is made:

- Each instrument has an anchor, the price it moves around.
- Eight waves are added to it, the slower the higher. A wave picks a
  height at fixed points from a hash of the symbol and the point, and
  moves in a straight line to the next.

  | From one point to the next | At most, of the anchor |
  | -------------------------- | ---------------------- |
  | 90 days                    | 9 percent              |
  | Three weeks                | 5.5 percent            |
  | Five days                  | 3 percent              |
  | A day                      | 1.6 percent            |
  | Five hours                 | 0.8 percent            |
  | An hour                    | 0.35 percent           |
  | Five minutes               | 0.14 percent           |
  | Half a minute              | 0.05 percent           |

  The slow ones are there for the charts: without them a month would look
  like noise around one price. No length divides another, so no hour of
  the day looks different from the rest.

- The price stays within 20.44 percent of its anchor, the sum of the
  waves, so it never reaches zero.
- It moves by at most 0.03 percent of the anchor from one bucket to the
  next.

A history reads the same walk at other moments. So it needs no table
either, and it agrees with every quote and every fill of the mock broker.

The walk has no nights and no weekends. While the mock is selected, the page
of a share says in small print that its market is simulated and never closes.

It is whole numbers throughout. A price is a bigint at the price scale,
the hash works on 32-bit integers with `Math.imul` and bit operations,
and the only division is bigint division. A test reads the sources and
fails on `Math.random`, `Number(` or a decimal literal, and property
tests hold the band, the step and the determinism.

| Symbol | Name                | Anchor  |
| ------ | ------------------- | ------- |
| `ACME` | Acme Robotics       | $128.40 |
| `NOVA` | Nova Grid Power     | $46.25  |
| `ORBT` | Orbit Freight Lines | $18.73  |

The companies and the prices are made up.

## A real adapter

It answers with the price of the moment it is asked for, or the last
price it has with that time as `asOf`. It throws a retryable
`ProviderError` for an outage, so the interface can say to try again.

For a history it gives as many prices as it was asked for. A market is
closed at night, and a vendor sends bars and not moments. So for a moment
without a price of its own it gives the last one before it, and never the
next one: nobody knew that yet. Watch two things that vendors do and this
port does not allow. A price that is corrected for a split no longer fits
the number of shares in the ledger of that time. And the last bar of the
history and the quote can come from two feeds that disagree.
