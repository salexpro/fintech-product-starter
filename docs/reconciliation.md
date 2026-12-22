# Reconciliation with the bank

The ledger says how much cash the platform has at its bank. The bank
says so too, on its statements. Reconciliation compares the two, line by
line, and shows what does not agree and what to do about it. It never
moves money and never posts a journal.

- Pure rules: `src/domain/reconciliation`
- Import, matching and reads: `src/server/reconciliation`
- Tables: `src/server/db/schema/reconciliation.ts`
- Statements: [the statements port](providers/statements.md)
- When something is wrong: [the runbook](runbooks/reconciliation.md)
- Why it is built this way: [ADR 0018](adr/0018-bank-reconciliation.md)

It covers the platform's bank account: dollars in the `available` bucket
of `plat:bank` ([the ledger](ledger.md)). The records of the custodian
and the share positions at the broker are not compared yet.

## The two sides

**The bank's side** is the lines of its statements. A statement covers a
period, from its start up to its end and not including it. The end is
the cut-off, and the bank decides it. `booked_at` puts a line on its
day. The value date is only shown.

**The ledger's side** is every entry on `plat:bank`, `available`. A
journal has at most one, so one line of the bank is one journal. Money
in `pending` is not cash and is not compared.

A journal's own time is when the row was written, on the database's
clock. So a movement takes its date from the record behind it
(`bankMovements`):

| Journal                                  | Its date                    |
| ---------------------------------------- | --------------------------- |
| `deposit.settled`, `withdrawal.settled`  | `transfers.settled_at`      |
| The `.reverted` of either                | `transfers.completed_at`    |
| `trade.settled`                          | `order_fills.executed_at`   |
| Any other, such as `pnpm persona:fund`'s | When the journal was posted |

## How a line finds its journal

Every rule needs the same direction, the exact amount, and a line and a
journal nothing else has used. A reference that names two records names
none. The rules, in the order they are tried:

| Rule               | What names the journal                                                                | Why it is safe                                         |
| ------------------ | ------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| `bank_reference`   | The bank's reference of a transfer, and the kind of line                              | The bank issued it, and the kind keeps a return apart  |
| `our_reference`    | Our transfer id, given back by the bank, when no reference of the bank contradicts it | We made the id                                         |
| `broker_fill`      | The broker's id of a fill                                                             | The broker issued it, one line a fill                  |
| `in_and_out`       | A line and its return, for a transfer that ended before the ledger booked either      | The two cancel out, and we booked neither              |
| `paired_by_person` | A person names the line that cancels this one                                         | Same amount, opposite direction, both without a record |

No rule goes by the amount and the date alone. Equal amounts are common,
and a wrong match hides two mistakes. A trigger in the database refuses
a match of unequal amounts whatever the code does.

## What is left

A side without a match is one of three things:

- **Not due.** The ledger booked it after the last cut-off.
- **Late.** It is within three whole calendar days after its own day
  (`RECON_GRACE_DAYS`), which covers a weekend. Nothing is written and
  nobody has to act.
- **A break.** It will not sort itself out by waiting.

| Break               | On screen                | When it opens                                                                                       |
| ------------------- | ------------------------ | --------------------------------------------------------------------------------------------------- |
| `duplicate_at_bank` | Booked twice by the bank | At once                                                                                             |
| `amount_differs`    | Amounts differ           | At once. It holds both sides                                                                        |
| `unknown_at_bank`   | Not known here           | At once                                                                                             |
| `not_in_ledger`     | Missing in the ledger    | At once when no background work will book it, such as for a parked transfer. Otherwise after 3 days |
| `not_at_bank`       | Missing at the bank      | Once statements cover its day and three more                                                        |

**What is from before the first statement is none of these.** A bank is
often connected to a ledger that has a history. The opening balance of
the first statement covers what the ledger dates before it, so no line is
expected for it and no break opens. One that was on its way then, whose
line comes on a statement, is matched as any other.

A statement that has not come is no break. The home and the page warn
about it instead.

Matching has no age limit. A return weeks after the app stopped asking
the bank ([the return window](flows/deposit.md#the-return-window)) still
shows up here, as a break at once.

A line can come for a journal whose break somebody has already ended,
for another amount. It opens a break of its own, "Amounts differ", that
holds only the line. The accepted amount stays where it was, and the two
together are the real difference.

A second line for a movement that has its line is "Booked twice", also
when the bank gave it another reference.

An open break is looked at again on every check. When more is known,
its type changes: a line nobody knew becomes "Amounts differ" once the
ledger books the other side for another amount.

## How a break ends

- **Cleared**, by the app: the missing side came and matched exactly.
- **Resolved**, by an ops admin, behind a fresh code, with one reason:

| Reason              | For                                                                | Effect                                                             |
| ------------------- | ------------------------------------------------------------------ | ------------------------------------------------------------------ |
| `OFFSET_AT_BANK`    | Not known here, booked twice                                       | Pairs the line with one that cancels it. Both leave the difference |
| `BANK_FEE_ACCEPTED` | Amounts differ, and the bank has less than we do                   | The amount stays in the difference, as accepted                    |
| `EXPLAINED_OUTSIDE` | Every type, and `not_in_ledger` only when nothing here can book it | The amount stays in the difference, as accepted                    |

`not_in_ledger` takes no reason while its record can still book it. The
bank moved money for a record of ours, so the record has to be booked:
resolve the parked transfer, or end the stuck order. A later check then
clears the break. A transfer or an order that has ended can never book
it. Then the bank can undo the line, which cancels it out, or a person
accepts it as explained.

### A return nothing can book

The app books a return when the bank's answer says so, and it asks by
the bank's reference. A payout whose answer was lost has none. Staff can
mark it settled, since the bank did pay it. When the bank then sends it
back, the statement shows the return, and nobody can be asked about it.

So the break can be accepted as explained, and its page says what that
leaves: the ledger still has the transfer as settled, and the money has
to be settled with the customer outside the app first. The amount stays
in the difference, as accepted. The missing flow would take the bank's
reference from the statement, so the usual return could book it.

Both ends are final. When a person accepted a break and its other side
comes afterwards, the two are matched all the same, the break stays
resolved, and its page says it no longer counts.

**There is no correcting journal.** The ledger has no account for bank
fees or for money whose owner is not known, and a free posting would go
around the flows. So an accepted fee stays a difference for good, in
plain sight. Booking one needs a suspense account, a posting template
and a second person's approval, together.

## The proof of a day

For each statement, worked out when it is read:

```text
bank - ledger = in flight + open breaks + accepted + unexplained
```

- **In flight**: one side booked it before the cut-off and the other
  after, or has not yet and is still within its time.
- **Unexplained** is what is left, worked out last, so nothing hides in
  the others. It is zero unless the bank and the ledger differed when
  statements began, or something that should be a break is not one.
- **From before the first statement** (`atOpening`) is the part of it
  that was there at the start: the opening balance of the first
  statement, minus what the ledger had at that moment. A movement whose
  line came later, or that is in a break, is not counted in it. It is the
  same on every day, and as long as it is not zero no day is green.

The proof shows what is known now, so the proof of an old day changes
when a break ends. A break stays in the sums of every later day until it
ends.

| Day           | On screen     | What it says                                                                   |
| ------------- | ------------- | ------------------------------------------------------------------------------ |
| `unexplained` | Not explained | An amount is left, or a side the last check should have made a break of        |
| `open`        | Open break    | A break of this day is open                                                    |
| `waiting`     | Waiting       | Something of this day has no other side yet, and may still get it              |
| `carried`     | Carried over  | Nothing of this day is open or waits, and something of a day before is or does |
| `accepted`    | Accepted      | Everything has its match but what a person accepted                            |
| `clean`       | Agrees        | Everything booked up to the end of the day has its match. The only green one   |

The status goes by the sides without a match and not by their sum. A
deposit and a withdrawal of one amount that are both missing add up to
zero, and the day still says that it waits.

A side whose time runs out at midnight becomes a break at the next
check. Until that check has run it still counts as waiting. A check that
runs to its end keeps when it ran, up to where statements had come and
which journals were there (`checked_at`, `checked_to` and
`checked_journals_before` in `recon_sources`). A side it saw past its
time and made no break of is "Not explained" from then on, however late
the next check is.

It reads the whole history of `plat:bank`, once for a page of days. A
business with years of it would keep a checkpoint a day.

## How it runs

`reconciliation.bank` is a sweeper, after the transfers' and before the
webhooks' ([ADR 0007](adr/0007-background-work-on-serverless.md)). Every
fifteen minutes it:

1. asks the bank for the statement after the last one, outside any
   transaction, and imports it, until there is none;
2. decides the lines without a match, 500 at a time;
3. opens breaks for the journals that statements should have by now.

Each step is a transaction of its own that locks the row of the source
in `recon_sources` with SKIP LOCKED, so two runs take turns. A person
ending a break waits for the same lock. No place is kept: a line is done
when it has a match or a break, so a run that is stopped anywhere is
picked up by the next.

**An import is all or nothing.** It checks the asset, the period, the
number after the last one, the opening balance against the last closing
one, and that the lines add up. The same statement again writes nothing.
One that fails a check is refused whole: the source keeps the code, a
high severity audit row is written when the code changes, the sweeper
counts it as `stuck`, and later statements wait. A bank that is down is
tried again with a growing wait. After 36 hours without a statement that
counts as `stuck` too.

Statements, lines and matches cannot be edited or deleted. The bank's
words are cut to 80 characters with long numbers masked before they are
stored, and are never logged.

## Who sees what

`ops:recon:read` opens it, for reviewers, admins and auditors.
`ops:recon:resolve` ends a break, for admins. A break about a person's
own account does not exist to them: lists, counts and lines leave it
out, and its page answers 404. The sums of a day stay whole for
everyone ([the threat model](security.md)).

## What it leaves out

- The custodian's records and the broker's share positions.
- One line of the bank for many journals, as a broker that settles in a
  batch books it.
- Booking a return for a transfer without the bank's reference
  ([why](#a-return-nothing-can-book)).
- Correcting journals, and matching unequal amounts by hand.
- Reading statement files. An adapter does that behind the port.
- Bank holidays, and assigning a break to a person.
