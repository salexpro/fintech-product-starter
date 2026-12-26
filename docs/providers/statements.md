# Statements

The statements of the platform's own bank account, which
[reconciliation](../reconciliation.md) checks the ledger with. It is a
kind apart from [the rails](rails.md): many platforms move money through
one vendor and read their statements from the bank.

- The port: `src/server/providers/statements/port.ts`
- The mock: `src/server/providers/statements/mock.ts`
- The setting: `STATEMENTS_PROVIDER`, `mock` by default

## The port

`nextStatement({ afterSequence, now })` answers with the statement after
that number, with the first one when it is null, or with null when the
bank has not published it yet.

A statement has an id, a number, a period, an opening and a closing
balance, and its lines. A line has the bank's own id, a direction, an
amount in cents, a kind, when it was booked, the bank's reference and
the reference of ours the bank gave back. The import checks all of it
before it believes any of it.

## The mock

A statement covers a day in UTC and comes out ten minutes after the day
ends, also when nothing happened. The first one covers the day the
account was first used or asked about.

It is written from what the mock bank and the mock broker remember, and
never from the ledger, the transfers or the orders. A bank that copied
the ledger would always agree with it. A test drops those tables and
asks for statements. A statement is kept as it came out, so asking again
gets the same one.

A transfer the bank returned before it settled is booked in and out. A
fill is booked as one line, in the cents the order's fills round to.

### Magic amounts

The cents of a deposit or a bank withdrawal pick a fault of the
statement. The transfer itself goes well. They are apart from the
endings of [the rails](rails.md#magic-amounts) and of screening. Share
orders have none, since their cents follow the market.

| Amount ends in | Outcome        | What happens                                                                                          |
| -------------- | -------------- | ----------------------------------------------------------------------------------------------------- |
| `18`           | `fee_taken`    | The bank keeps a fee of 1.00: it books 1.00 less of a deposit and 1.00 more of a payout. From 2.00 up |
| `19`           | `never_booked` | The line is on no statement                                                                           |
| `21`           | `booked_twice` | The bank books the line twice                                                                         |
| `22`           | `no_reference` | The line has no reference, so nothing says what it is                                                 |
| `23`           | `booked_late`  | The bank books the line a day later                                                                   |

A deposit of `310.18` shows up as "Amounts differ" the day after, and
one of `50.19` as "Missing at the bank" four days after.

`statementSandbox()?.addLine()` has the mock bank book a line nothing
asked for. The demo world and the tests use it.

`mockStatementsBy()` works out every statement up to a moment at once.
The demo world begins with a hundred days of them. A test holds them to
the ones the mock gives when it is asked day by day.

## A real adapter

- Give each statement a number that goes up by one. When the bank does
  not number them, count its business days or files, and never skip one:
  a gap stops the import on purpose.
- Answer the same question with the same statement. When the bank
  corrects a statement, it is new lines on a later one. The same id with
  other content is refused.
- Give each line an id that never changes and is never used twice.
- Pass the references through as they are, and pass our transfer id to
  the bank with each payment, so it comes back on the line.
- Give the bank's words in `description`. The import shortens and masks
  them.
