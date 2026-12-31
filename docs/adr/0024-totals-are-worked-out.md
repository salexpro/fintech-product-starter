# 0024: Totals of the past are worked out, not kept

Status: accepted

Date: 2026-12-26

## Context

The home page shows what a customer has in all, and a line of it over a week,
a month or three. The ledger has balances of now and entries of the past. It
has no total of last Tuesday.

The usual way is a table with a total for each customer and day, filled by a
job at night. Such a table is a second set of books. It has to be filled for
every customer, also those who never look. It is wrong after a return that
arrives late, a price that was corrected or a night on which the job did not
run, and nothing says so. And its line ends at yesterday, next to a total of
now.

## Decision

- **A total of the past is what the customer has now, with the changes since
  then taken back,** at the prices of that moment. The changes are the ledger
  entries of the customer. Nothing is written.
- **It starts from the balance and goes back.** So the line ends at the total
  beside it by construction, and not because two sums happen to agree.
- **A change has the date of its record, on the app's clock,** and not the
  time its journal was written. A history that was written at once, as the
  demo's is, has its real dates.
- **Prices of the past come from the port,** which promises that a price in a
  history and a quote for the same moment are the same.
- **No line rather than a wrong one.** Without the past of one share the route
  answers 503 `PRICE_UNAVAILABLE`.
- **What a balance has and no entry explains counts from now on.** That
  happens only with TigerBeetle
  ([what a chart shows meanwhile](../ledger-tigerbeetle.md#what-a-chart-shows-meanwhile)).

## Consequences

- There is no job, no table and nothing to fill in after the fact. A late
  return changes the line from the day it happened.
- Every chart reads all entries of its customer. They are found through an
  index, and 10,000 of them take tens of milliseconds. For an account with
  millions, keep a sum per account and month, and read the entries after it.
- A correction of a record's date moves the change on the line.
- The history of a share is asked for with every chart that has it. A vendor
  that counts calls needs a cache in its adapter.
- What a share has cost follows the same way: it is worked out from the fills
  each time somebody looks, at the average cost, and not kept. While the
  fills do not come to the balance, there is no cost and no gain rather than a
  wrong one.
