# Market data

Market data says what an instrument costs. The app asks it through
`MarketDataPort`, and the mock is the default
(`MARKET_DATA_PROVIDER=mock`).

- The port: `src/server/providers/marketData/port.ts`
- The mock: `src/server/providers/marketData/mock.ts`
- The simulated prices: `src/domain/market/walk.ts`

## The port

| Method     | What it does                                  |
| ---------- | --------------------------------------------- |
| `quoteOf`  | The price of one instrument at a moment       |
| `quotesOf` | The prices of several, in the order asked for |

A quote is the price of one whole share at the instrument's price
scale, the moment it is for and when to ask again. There is one price:
the demo has no spread between buying and selling.

Unlike the other ports, this one is called from a route. A price is a
read with no side effect, and an order cannot be sized without one. A
provider that cannot answer throws `ProviderError`, and the route
answers 503 `PRICE_UNAVAILABLE` with a time to try again.

## The mock: a walk with no state

The mock keeps nothing. A price is a pure function of the symbol and a
time bucket of five seconds, so the same symbol at the same moment has
the same price on any machine, in any process. A test can work out
tomorrow's price, and two instances of the app never disagree.

How a price is made:

- Each instrument has an anchor, the price it moves around.
- Three waves are added to it: an hour long, four percent high; five
  minutes long, one percent high; thirty seconds long, about a tenth of
  a percent high. A wave picks a height at fixed points from a hash of
  the symbol and the point, and moves in a straight line to the next.
- The price stays within 5.12 percent of its anchor, so it never
  reaches zero.
- It moves by at most a tenth of a percent of the anchor from one
  bucket to the next.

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
