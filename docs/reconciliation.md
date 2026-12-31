# Reconciliation with the bank

The ledger says how much cash the platform has at its bank, and so do the bank's
statements. Reconciliation compares them line by line and shows what does not
agree. It never moves money and never posts a journal.

It covers dollars in the `available` bucket of `plat:bank`. The rules are in
`src/domain/reconciliation`, the import and the matching in
`src/server/reconciliation`, and the statements come through a
[port](providers/statements.md). When something is wrong, open
[the runbook](runbooks/reconciliation.md). Why it is built like this is in
[ADR 0018](adr/0018-bank-reconciliation.md).

## The two sides

**The bank's side** is the lines of its statements. A statement runs from its
start up to its cut-off, which the bank decides, and `booked_at` puts a line on
its day.

**The ledger's side** is every entry on `plat:bank`, `available`. A journal has
at most one, so one line of the bank is one journal. A movement takes its date
from the record behind it and not from the journal's own time:
`transfers.settled_at`, `transfers.completed_at` for a return, or
`order_fills.executed_at`.

## How a line finds its journal

Every rule needs the same direction, the exact amount, and a line and a journal
nothing else has used. In this order:

| Rule               | What names the journal                                                                |
| ------------------ | ------------------------------------------------------------------------------------- |
| `bank_reference`   | The bank's reference of a transfer, and the kind of line                              |
| `our_reference`    | Our transfer id, given back by the bank, when no reference of the bank contradicts it |
| `broker_fill`      | The broker's id of a fill                                                             |
| `in_and_out`       | A line and its return, for a transfer that ended before the ledger booked either      |
| `paired_by_person` | An admin names the line that cancels this one                                         |

**No rule goes by the amount and the date alone.** Equal amounts are common, and
a wrong match hides two mistakes. A trigger in Postgres refuses a match of
unequal amounts whatever the code does.

## What is left

A side without a match is **not due** (booked after the last cut-off), **late**
(within three calendar days, `RECON_GRACE_DAYS`, which covers a weekend) or a
**break**:

| Break               | On screen                | When it opens                                                                              |
| ------------------- | ------------------------ | ------------------------------------------------------------------------------------------ |
| `duplicate_at_bank` | Booked twice by the bank | At once, also under another bank reference                                                 |
| `amount_differs`    | Amounts differ           | At once                                                                                    |
| `unknown_at_bank`   | Unknown bank line        | At once                                                                                    |
| `not_in_ledger`     | Missing in the ledger    | At once when no background work will book it, such as a parked transfer. Else after 3 days |
| `not_at_bank`       | Missing at the bank      | Once statements cover its day and three more                                               |

- **What the ledger has from before the first statement opens no break.** The
  opening balance covers it.
- **Matching has no age limit.** A return weeks after
  [the return window](flows/deposit.md#the-return-window) still shows up here.
- **An open break is looked at again on every check,** and its type changes when
  more is known.
- **A line for a journal whose break was already accepted,** for another amount,
  opens a break of its own. The two together are the real difference.

## How a break ends

**Cleared** by the app, when the missing side came and matched exactly. Or
**resolved** by an admin, behind a step-up code, with one reason:

| Reason              | For                                                                | Effect                                                             |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `OFFSET_AT_BANK`    | Unknown bank line, booked twice                                    | Pairs the line with one that cancels it. Both leave the difference |
| `BANK_FEE_ACCEPTED` | Amounts differ, and the bank has less than we do                   | The amount stays in the difference, as accepted                    |
| `EXPLAINED_OUTSIDE` | Every type, and `not_in_ledger` only when nothing here can book it | The amount stays in the difference, as accepted                    |

Both ends are final. `not_in_ledger` takes no reason while its record can still
book it. The bank moved money for a record of ours, so book the record: resolve
the parked transfer or end the stuck order, and a later check clears the break.

**There is no correcting journal.** The ledger has no account for bank fees or
for money whose owner is not known, so an accepted fee stays a difference for
good, in plain sight. Booking one needs a suspense account, a posting template
and a second approval, together.

### A return nothing can book

The app books a return when the bank's answer says so, and it asks by the bank's
reference. A payout whose answer was lost has none. An admin can mark it
settled, since the bank did pay it. If the bank then sends it back, the
statement shows the return, and nobody can be asked about it.

Accept the break as explained, and settle the money with the customer outside
the app first. The ledger still has the transfer as settled. The missing flow
would take the bank's reference from the statement, so the usual return could
book it.

## The proof of a day

For each statement, worked out when it is read:

```text
bank - ledger = in flight + open breaks + accepted + unexplained
```

**In flight** is what one side booked before the cut-off and the other has not,
or not yet. **Unexplained** is worked out last, so nothing hides in the others.
It is zero unless the bank and the ledger differed when statements began
(`atOpening`), or something that should be a break is not one.

| Day           | On screen     | What it says                                                          |
| ------------- | ------------- | --------------------------------------------------------------------- |
| `unexplained` | Not explained | An amount is left, or the last check missed a break                   |
| `open`        | Open break    | A break of this day is open                                           |
| `waiting`     | Waiting       | Something of this day has no other side yet, and may still get it     |
| `carried`     | Carried over  | Nothing of this day, but something of an earlier one is open or waits |
| `accepted`    | Accepted      | Everything has its match but what was accepted                        |
| `clean`       | Agrees        | Everything booked up to the end of the day has its match              |

The status goes by the sides without a match and not by their sum: a missing
deposit and a missing withdrawal of one amount add up to zero, and the day still
waits. An old day changes when a break ends, since the proof shows what is known
now.

It reads the whole history of `plat:bank` for each page of days. A business with
years of it needs a checkpoint a day.

## How it runs

`reconciliation.bank` is a sweeper. Every fifteen minutes it imports the next
statements, decides the lines without a match and opens breaks for what should
have come. Each step commits on its own and nothing keeps a place, so a run that
is stopped anywhere is picked up by the next.

**An import is all or nothing.** It checks the asset, the period, the
statement's number, the opening balance against the last closing one, and that
the lines add up. A statement that fails is refused whole, with a high severity
audit row, and later ones wait. That counts as `stuck`, and so do 36 hours
without a statement.

Statements, lines and matches cannot be edited or deleted. The bank's words are
cut to 80 characters with long numbers masked, and never logged.

## Who sees what

Reviewers, admins and auditors read it (`ops:recon:read`), and an admin ends a
break. A break about a person's own account does not exist to them. The sums of
a day stay whole for everyone, which can give one away
([the threat model](security.md)).

## What it leaves out

- The custodian's records and the broker's share positions.
- One line of the bank for many journals, as a broker that settles in a batch
  books it.
- Booking a return for a transfer without the bank's reference.
- Correcting journals, and matching unequal amounts by hand.
- Reading statement files. An adapter does that behind the port.
- Bank holidays, and assigning a break.
