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
  first keystroke. What is typed is read as a person reads it
  ([below](#reading-what-is-typed)). A pasted amount that could be read
  two ways, such as "1,234", is refused rather than guessed.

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

### Reading what is typed

A person types "1,500.00" with the comma, and a phone keypad may have a
comma and no point. So a "," or a "." does not say by itself what it is.
The digits after it do (`typeAmount` in `packages/ui/lib/amount.ts`):

| Typed                                   | Is read as    | Why                                                    |
| --------------------------------------- | ------------- | ------------------------------------------------------ |
| "12,5", "12.5"                          | 12.5          | One digit or two after a mark are decimals             |
| "1,500", "1.500", two decimals or fewer | 1500          | Three digits after it make a group, and nothing else   |
| "1,500", "1.500", more decimals         | 1500 or 1.5   | It can be both. The marks of the field's locale decide |
| "1.500,00", "1.234.567"                 | 1500, 1234567 | A second mark shows what the first one was             |
| "1,2345", more decimals                 | 1.2345        | Four digits are no group                               |

- Whenever a typed mark was taken for grouping, or could have been, the
  field says under itself what it read, in full: "Read as 1,500.00 USD".
  One and a bit is written "1.234000", which nobody takes for a thousand.
- Backspace takes back a key and never makes the amount larger. Once the
  person has left the field, or edits the middle of the amount, the marks
  on screen are the field's own and stay what they are.

The rule before this one took every typed mark for the decimal point. Then
"1,500.00" in dollars became "1.50", since the third digit had no place,
and a deposit of 1.50 went out. A field that quietly drops a key is worse
than one that has to work out what a mark means.

## Consequences

- No float can reach a balance. A test reads the money sources and fails
  on `Number(`, `parseFloat`, `Math.` and decimal literals.
- The typing rule has a price. Where three digits can be read two ways,
  somebody is read wrong: with six decimals, "1,500" typed in en-US by a
  person who means one and a half is 1500. The field says so at once, and
  the button and the dialog that asks for a code name the amount again
  before money moves. The field's `locale` should be the reader's.
- A test types every text of up to eight keys, in en-US and de-DE, and
  compares what the field holds with a strict reader of its own.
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
  the rounding modes, the allocation sum and what is typed.
