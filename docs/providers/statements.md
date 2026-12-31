# Statements

Statements of the platform's own bank account, which
[reconciliation](../reconciliation.md) checks the ledger with. The interface is
`src/server/providers/statements/port.ts`. It is apart from [the rails](rails.md),
since the bank and the vendor that moves the money are often two companies.

## The mock

One statement per UTC day, ten minutes after it ends. It is written from what the mock
bank and broker remember, never from the ledger, or the two could not disagree.

### Magic amounts

The transfer goes well, and the statement is wrong:

| Amount ends in | Outcome        | What happens                                                                                          |
| -------------- | -------------- | ----------------------------------------------------------------------------------------------------- |
| `18`           | `fee_taken`    | The bank keeps a fee of 1.00: it books 1.00 less of a deposit and 1.00 more of a payout. From 2.00 up |
| `19`           | `never_booked` | The line is on no statement                                                                           |
| `21`           | `booked_twice` | The bank books the line twice                                                                         |
| `22`           | `no_reference` | The line has no reference, so nothing says what it is                                                 |
| `23`           | `booked_late`  | The bank books the line a day later                                                                   |

A deposit of 310.18 shows up as "Amounts differ" the day after, and one of 50.19 as
"Missing at the bank" after four days.

## A real adapter

- **Number the statements without gaps.** A gap stops the import on purpose. If the
  bank does not number them, count its business days or files.
- The same question gets the same statement, for good. A correction comes as new
  lines on a later one. A known id with other content is refused.
- Line ids never change and are never used twice.
- Pass both references through as they are, and the bank's words in `description`. The
  import shortens and masks them.
