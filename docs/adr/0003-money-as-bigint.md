# 0003: Money is a bigint count of minor units

Status: accepted

Date: 2026-11-29

## Context

JavaScript numbers are binary floats. `0.1 + 0.2` is not `0.3`, and whole
numbers stop being exact past 2^53, which a stablecoin with six decimals
reaches at about nine billion units. One slip in a balance is a support
ticket at best and a reconciliation break at worst.

## Decision

An amount is a `bigint` count of the asset's minor unit, from the route
handler to the database row.

- Each asset has a `scale`: 2 for USD, 6 for ACUSD and shares, 4 for prices
  (`src/domain/money/assets.ts`).
- Postgres stores `numeric(38,0)`, and the driver maps it to `bigint`.
- The API takes and returns decimal strings such as `"10.50"`, never JSON
  numbers. `parseDecimal` is strict: no exponent, no grouping, and no more
  decimals than the scale. It refuses what it would have to round.
- Only division can round, and `divide` takes the rounding mode as a
  required argument. `allocateUnits` splits an amount with the largest
  remainder method, so the parts add up to the total.
- For display the `bigint` is rounded first, and `Intl.NumberFormat` gets an
  exact decimal string.

### Rounding rule

| Case                      | Rounds  | Why                                       |
| ------------------------- | ------- | ----------------------------------------- |
| Buy notional              | up      | The customer pays the next cent           |
| Sell proceeds             | down    | The customer receives the cent below      |
| ACUSD to USD at par       | down    | Pay out no more than was taken in         |
| USD to ACUSD at par       | exact   | Six decimals hold every two decimal value |
| Display with fewer digits | half up | Matches what people expect to read        |

Trades and conversions round against the customer by less than one minor
unit, so the platform is never short by a fraction it cannot pay. The rule is
code (`src/domain/money/notional.ts`), and a call site cannot pick another
one by accident. An order that fills in parts rounds once, on the running
total ([the cents of a fill](../flows/orders.md#the-cents-of-a-fill)).

### Reading what is typed

People type "1,500.00", and some phone keypads have a comma and no point.
The first version took every typed mark for the decimal point. "1,500.00" in
dollars became "1.50", because the third digit had no place, and a deposit of
1.50 went out.

So the digits after a mark decide what it was (`typeAmount` in
`packages/ui/lib/amount.ts`):

- One or two digits make decimals: "12,5" is 12.5.
- Three digits make a group in an asset with two decimals: "1,500" and
  "1.500" are 1500. With more decimals it can be either, and the locale of
  the field decides.
- Whenever a mark was read as grouping, or could have been, the field says
  what it read: "Read as 1,500.00 USD".
- A pasted amount that reads two ways is refused.

## Alternatives

A decimal library gets the arithmetic right. It is also a dependency in every
layer, and its values still have to become something the database and JSON can
carry.

## Consequences

- A test reads the money sources and fails on `Number(`, `parseFloat`,
  `Math.` and decimal literals.
- `bigint` does not survive `JSON.stringify`. Amounts cross every boundary as
  strings, and the conversion is in one place.
- Mixing scales is a bug TypeScript does not catch. `Money` pairs an amount
  with its asset, and its helpers refuse to combine two assets.
- Some input is still read wrong. With six decimals, "1,500" in an en-US field
  is 1500, even if one and a half was meant. The hint under the field, the
  button and the step-up dialog all name the amount before money moves. Pass
  the field the reader's locale.
- Intl reads a decimal string exactly from `Intl.NumberFormat` v3 (ES2023)
  on. The formatters check at load and keep a `bigint` path for older
  engines.
