# 0003: Money is a bigint count of minor units

Status: accepted

## Context

JavaScript numbers are binary floats. `0.1 + 0.2` is not `0.3`, and whole
numbers stop being exact past 2^53. A stablecoin amount with six decimals
reaches that limit at about nine billion units. One rounding slip in a
balance is a support ticket at best and a reconciliation break at worst.

Decimal libraries solve the arithmetic, but they add a dependency to every
layer, and their values still have to be turned into something the
database and JSON can carry.

## Decision

An amount is a `bigint` count of the asset's minor unit, from the API
handler to the database row.

- Each asset has a `scale`, the number of decimals its minor unit stands
  for. USD has 2, ACUSD has 6, shares have 6 and prices have 4. The list
  lives in `src/domain/money/assets.ts`.
- The database stores amounts as `numeric(38,0)` and the driver maps them
  to `bigint`.
- The API sends and receives decimal strings such as `"10.50"`, never
  JSON numbers. `parseDecimal` reads them strictly: no exponent, no
  grouping, no leading plus, and no more decimals than the scale. It
  refuses a value it would have to round.
- Arithmetic is `bigint` arithmetic. The only step that can round is a
  division, and `divide` takes the rounding mode as a required argument.
- `allocateUnits` splits an amount by weights with the largest remainder
  method, so the parts always add up to the total.
- Display formatting rounds the amount as a `bigint` first, then hands
  `Intl.NumberFormat` the result as an exact decimal string. The digits,
  the grouping and the decimal mark follow the locale, and Intl has
  nothing left to round. The compact form, such as "$22.3K", is rounded
  once by Intl from the exact amount. A loss shows a true minus sign
  (U+2212), and a value that shows as zero has no sign.
- Amount entry keeps the value a plain decimal string with "." from the
  first keystroke. A typed "," or "." is always the decimal point,
  whatever the locale, and the field adds grouping itself. A pasted
  amount that could be read two ways, such as "1,234", is refused rather
  than guessed.

### Rounding rule

Each case that can round has one fixed mode:

| Case                      | Rounds  | Why                                       |
| ------------------------- | ------- | ----------------------------------------- |
| Buy notional              | up      | The customer pays the next cent           |
| Sell proceeds             | down    | The customer receives the cent below      |
| ACUSD to USD at par       | down    | Pay out no more than was taken in         |
| USD to ACUSD at par       | exact   | Six decimals hold every two decimal value |
| Display with fewer digits | half up | Matches what people expect to read        |

Trades and conversions round against the customer by less than one minor
unit. The platform is then never short by a fraction it cannot pay, and
the ledger never books money that does not exist. The rule is code, in
`src/domain/money/notional.ts`, so call sites cannot pick a different one
by accident. An order that fills in parts rounds once, on the running
total of its fills, so the parts never add up to more than one rounding
(`src/domain/orders/fills.ts`).

## Consequences

- No float can reach a balance. A test reads the money sources and fails
  on `Number(`, `parseFloat`, `Math.` and decimal literals.
- The typing rule has a price. Someone who types a thousands separator
  by hand gets a decimal point: with six decimals, "1,000" typed in
  en-US is the value 1, shown as "1.000", while the same text pasted is
  refused as ambiguous. That is what makes a comma keypad work. The
  amount can only come out smaller, never larger, and the field shows
  the point at once. The field's `locale` should be the reader's, so the
  point reads as one, and an amount must be shown again in full before
  money moves.
- Intl reads a decimal string exactly only from Intl.NumberFormat v3
  (ES2023). An older engine would turn it into a float, so the formatters
  check once at load and keep a `bigint` path for such an engine. That
  path writes the decimals as ASCII digits. For the compact form it cuts
  the amount to whole units when Intl shortens it: a tenth of a short
  unit is then at least 100 units and every tie is a whole number, so
  Intl's half up rounding of the cut is that of the exact amount.
  Otherwise it rounds half up to whole units once.
- `bigint` does not survive `JSON.stringify`. Amounts cross every
  boundary as decimal strings, and the conversion happens in one place.
- Mixing scales is a bug the type system does not catch. The `Money` type
  pairs an amount with its asset, and its helpers refuse to combine two
  assets.
- Property tests cover the round trip between strings and minor units,
  the rounding modes and the allocation sum.
